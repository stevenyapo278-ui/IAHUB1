const express = require('express');
const { body, validationResult } = require('express-validator');
const prisma = require('../prismaClient');
const { authenticate } = require('../middleware/auth');
const { requirePermission } = require('../middleware/permissions');
const { sendEmail, sendAiDraftEmail } = require('../services/emailSender');
const { recordFirstResponse } = require('../services/slaService');


// Convertit le HTML en texte simple pour le followup GLPI (champ texte, pas de rendu HTML)
function htmlToPlainText(html) {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const router = express.Router();

// Vérifie le secret partagé utilisé par n8n pour créer des brouillons
function authenticateN8n(req, res, next) {
  const secret = req.headers['x-webhook-secret'];
  if (!secret || secret !== process.env.N8N_WEBHOOK_SECRET) {
    return res.status(401).json({ error: 'Secret webhook invalide' });
  }
  next();
}

// Création d'un brouillon de réponse IA (appelé par n8n)
router.post(
  '/',
  authenticateN8n,
  [body('recipientEmail').isEmail(), body('subject').notEmpty(), body('proposedContent').notEmpty()],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    const { ticketId, recipientEmail, subject, proposedContent } = req.body;

    const draft = await prisma.aiEmailDraft.create({
      data: {
        ticketId: ticketId ? Number(ticketId) : null,
        recipientEmail,
        subject,
        proposedContent,
      },
    });

    return res.status(201).json(draft);
  }
);

router.use(authenticate);

// Liste des brouillons (filtrable par statut) — réservée au staff (contient des contenus internes IA)
router.get('/', async (req, res) => {
  if (!['SUPERADMIN', 'ADMIN', 'HOTLINE', 'TECHNICIAN'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Accès refusé' });
  }
  const where = {};
  if (req.query.status) where.status = req.query.status;

  const drafts = await prisma.aiEmailDraft.findMany({
    where,
    include: {
      ticket: { select: { id: true, title: true } },
      reviewedBy: { select: { id: true, fullName: true, email: true, avatarUrl: true } },
    },
    orderBy: { createdAt: 'desc' },
  });

  return res.json(drafts);
});

// Modifier le contenu d'un brouillon en attente (édition inline depuis le centre de validation)
router.patch('/:id', requirePermission('emaildrafts.manage', ['ADMIN', 'TECHNICIAN']), async (req, res) => {
  const id = Number(req.params.id);
  const { proposedContent } = req.body;

  const draft = await prisma.aiEmailDraft.findUnique({ where: { id } });
  if (!draft) return res.status(404).json({ error: 'Brouillon introuvable' });
  if (draft.status !== 'PENDING') return res.status(400).json({ error: 'Seul un brouillon en attente peut être modifié' });

  if (typeof proposedContent !== 'string' || !proposedContent.trim()) {
    return res.status(400).json({ error: 'Contenu de réponse invalide' });
  }

  const updated = await prisma.aiEmailDraft.update({
    where: { id },
    data: { proposedContent },
  });

  return res.json(updated);
});

// Approuver un brouillon : déclenche l'envoi via n8n
router.post('/:id/approve', requirePermission('emaildrafts.manage', ['ADMIN', 'TECHNICIAN']), [body('recipientEmail').optional().isEmail()], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

  const id = Number(req.params.id);
  const { proposedContent, reviewNote, recipientEmail, ccRecipients } = req.body;

  const draft = await prisma.aiEmailDraft.findUnique({ where: { id } });
  if (!draft) return res.status(404).json({ error: 'Brouillon introuvable' });
  if (draft.status !== 'PENDING') return res.status(400).json({ error: 'Brouillon déjà traité' });

  const finalContent = proposedContent !== undefined ? proposedContent : draft.proposedContent;
  const finalRecipient = recipientEmail !== undefined ? recipientEmail : draft.recipientEmail;
  const finalCc = Array.isArray(ccRecipients) ? ccRecipients : draft.ccRecipients;

  // Remplacer le placeholder #EN_ATTENTE par le vrai numéro de ticket (pour l'archivage)
  const displayId = draft.ticketId || 'N/A';
  const resolvedContent = finalContent.replaceAll('#EN_ATTENTE', `#${displayId}`);
  const resolvedSubject = (draft.subject || '').replaceAll('#EN_ATTENTE', `#${displayId}`);

  try {
    // Envoi unifié (emailSender.sendAiDraftEmail) : contenu enveloppé à l'envoi avec la
    // signature du jour, #EN_ATTENTE résolu, réponse dans le fil Outlook d'origine et
    // CC = copies de la demande d'origine (repli automatique sur le dernier message
    // entrant du ticket si le brouillon n'en a pas). Un ccRecipients explicite de la
    // requête (même vide) est respecté tel quel.
    await sendAiDraftEmail({
      ticketId: draft.ticketId,
      draft,
      to: finalRecipient,
      cc: ccRecipients,
      content: finalContent,
    });
  } catch (err) {
    return res.status(502).json({ error: `Envoi échoué : ${err.message}` });
  }

  // Un email envoyé par un technicien/admin vaut première réponse au ticket.
  if (draft.ticketId) {
    await recordFirstResponse(draft.ticketId, req.user.sub).catch((err) =>
      console.error('[aiemaildraft] Enregistrement première réponse échoué:', err.message)
    );
  }

  const updated = await prisma.aiEmailDraft.update({
    where: { id },
    data: {
      status: 'APPROVED',
      proposedContent: resolvedContent,
      subject: resolvedSubject,
      recipientEmail: finalRecipient,
      ccRecipients: finalCc,
      reviewedById: req.user.sub,
      reviewedAt: new Date(),
      reviewNote: reviewNote || null,
      sentAt: new Date(),
    },
  });

  return res.json(updated);
});

// Rejeter un brouillon
router.post('/:id/reject', requirePermission('emaildrafts.manage', ['ADMIN', 'TECHNICIAN']), async (req, res) => {
  const id = Number(req.params.id);
  const { reviewNote } = req.body;

  const draft = await prisma.aiEmailDraft.findUnique({ where: { id } });
  if (!draft) return res.status(404).json({ error: 'Brouillon introuvable' });
  if (draft.status !== 'PENDING') return res.status(400).json({ error: 'Brouillon déjà traité' });

  const updated = await prisma.aiEmailDraft.update({
    where: { id },
    data: {
      status: 'REJECTED',
      reviewedById: req.user.sub,
      reviewedAt: new Date(),
      reviewNote: reviewNote || null,
    },
  });

  return res.json(updated);
});

// Suppression en masse de brouillons
router.post('/bulk-delete', requirePermission('emaildrafts.manage', ['ADMIN', 'TECHNICIAN']), async (req, res) => {
  const { ids } = req.body;
  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ error: 'Liste d\'IDs requise' });
  }
  if (ids.length > 100) {
    return res.status(400).json({ error: 'Maximum 100 suppressions à la fois' });
  }

  const numIds = ids.map(Number).filter((n) => !isNaN(n));
  const result = await prisma.aiEmailDraft.deleteMany({
    where: { id: { in: numIds } },
  });

  return res.json({ deleted: result.count });
});

// Restaure un brouillon rejeté en PENDING, pour pouvoir l'éditer et l'approuver à nouveau
// (ex: rejeté par erreur, ou contexte ayant changé depuis le rejet).
router.post('/:id/restore', requirePermission('emaildrafts.manage', ['ADMIN', 'TECHNICIAN']), async (req, res) => {
  const id = Number(req.params.id);

  const draft = await prisma.aiEmailDraft.findUnique({ where: { id } });
  if (!draft) return res.status(404).json({ error: 'Brouillon introuvable' });
  if (draft.status !== 'REJECTED') return res.status(400).json({ error: 'Seul un brouillon rejeté peut être restauré' });

  const updated = await prisma.aiEmailDraft.update({
    where: { id },
    data: {
      status: 'PENDING',
      reviewedById: null,
      reviewedAt: null,
      reviewNote: null,
      sentAt: null,
    },
  });

  return res.json(updated);
});

module.exports = router;

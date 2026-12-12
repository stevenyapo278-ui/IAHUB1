const express = require('express');
const prisma = require('../prismaClient');
const { decideApproval } = require('../services/hierarchicalApproval');
const { authenticate } = require('../middleware/auth');

// ── Validation hiérarchique — routes AUTHENTIFIÉES ──────────────────────────
// Le lien /approvals/:token reçu par e-mail ne suffit plus : le supérieur doit
// être connecté avec l'adresse destinataire (managerEmail). Les personnes en
// copie reçoivent l'e-mail pour information mais ne peuvent pas décider.
// Le token opaque reste nécessaire pour retrouver la demande, mais il ne permet
// plus à lui seul de décider.
// Montées dans app.js AVANT les routers /api ; l'authentification est appliquée
// ici explicitement.

const router = express.Router();

// Toutes les routes de ce router exigent une session valide.
router.use(authenticate);

// Seul le supérieur destinataire (managerEmail) peut consulter et décider. Les
// personnes en copie reçoivent l'e-mail d'information mais n'ont pas le pouvoir
// de validation — elles ne doivent pas pouvoir trancher à sa place.
function isAuthorizedReviewer(record, user) {
  const email = String(user?.email || '').trim().toLowerCase();
  const manager = String(record.managerEmail || '').trim().toLowerCase();
  return !!email && !!manager && email === manager;
}

function forbidden(res) {
  return res.status(403).json({
    error: 'Ce lien de validation est réservé au supérieur hiérarchique destinataire. '
      + 'Connectez-vous avec l’adresse e-mail à laquelle la demande a été envoyée.',
  });
}

async function resolveRecord(token) {
  if (!token || typeof token !== 'string') return null;
  return prisma.ticketApproval.findUnique({
    where: { token },
    include: {
      ticket: {
        select: {
          id: true, title: true, content: true, status: true, priority: true,
          approvalStatus: true, createdAt: true,
          requester: { select: { fullName: true } },
        },
      },
    },
  });
}

// GET /api/approvals/pending — espace de validation du supérieur connecté.
// Liste TOUTES les demandes en attente dont il est le destinataire désigné
// (managerEmail) : il n'a plus besoin de retrouver l'e-mail pour agir. Les
// personnes en copie ne voient rien ici — elles ne peuvent pas décider.
// Déclaré AVANT /:token pour ne pas être capturé comme un token.
router.get('/pending', async (req, res) => {
  try {
    const email = String(req.user?.email || '').trim();
    if (!email) return res.json({ count: 0, pending: [] });

    const records = await prisma.ticketApproval.findMany({
      where: { managerEmail: { equals: email, mode: 'insensitive' }, status: 'PENDING' },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        token: true,
        managerEmail: true,
        cc: true,
        status: true,
        createdAt: true,
        ticket: {
          select: {
            id: true, title: true, status: true, priority: true,
            approvalStatus: true, createdAt: true, deletedAt: true,
            requester: { select: { fullName: true } },
          },
        },
      },
    });

    const pending = records
      .filter((r) => r.ticket && !r.ticket.deletedAt)
      .map((r) => ({
        id: r.id,
        token: r.token,
        managerEmail: r.managerEmail,
        cc: r.cc || [],
        status: r.status,
        submittedAt: r.createdAt,
        ticket: {
          id: r.ticket.id,
          title: r.ticket.title,
          status: r.ticket.status,
          priority: r.ticket.priority,
          approvalStatus: r.ticket.approvalStatus,
          createdAt: r.ticket.createdAt,
          requesterName: r.ticket.requester?.fullName || null,
        },
      }));

    return res.json({ count: pending.length, pending });
  } catch (err) {
    console.error('[approvals] pending:', err.message);
    return res.status(500).json({ error: 'Erreur serveur' });
  }
});

// GET /api/approvals/:token — récapitulatif affiché par la page de validation
router.get('/:token', async (req, res) => {
  try {
    const record = await resolveRecord(req.params.token);
    if (!record || !record.ticket) {
      return res.status(404).json({ error: 'Lien de validation introuvable' });
    }
    if (!isAuthorizedReviewer(record, req.user)) return forbidden(res);
    return res.json({
      token: record.token,
      status: record.status,
      managerEmail: record.managerEmail,
      cc: record.cc || [],
      connectedAs: req.user.email,
      decidedAt: record.decidedAt,
      decisionComment: record.decisionComment,
      ticket: {
        id: record.ticket.id,
        title: record.ticket.title,
        content: record.ticket.content,
        status: record.ticket.status,
        priority: record.ticket.priority,
        approvalStatus: record.ticket.approvalStatus,
        createdAt: record.ticket.createdAt,
        requesterName: record.ticket.requester?.fullName || null,
      },
    });
  } catch (err) {
    console.error('[approvals] get:', err.message);
    return res.status(500).json({ error: 'Erreur serveur' });
  }
});

async function handleDecision(req, res, decision) {
  try {
    const record = await resolveRecord(req.params.token);
    if (!record || !record.ticket) {
      return res.status(404).json({ error: 'Lien de validation introuvable' });
    }
    if (!isAuthorizedReviewer(record, req.user)) return forbidden(res);
    if (record.status !== 'PENDING') {
      // Lien déjà utilisé : on affiche l'état plutôt que d'écraser la décision.
      return res.status(409).json({
        error: 'Cette demande a déjà fait l\'objet d\'une décision.',
        status: record.status,
        decidedAt: record.decidedAt,
        decisionComment: record.decisionComment,
      });
    }
    const comment = typeof req.body?.comment === 'string' ? req.body.comment : '';
    const ticket = await decideApproval({ record, decision, comment, actorEmail: req.user.email });
    return res.json({
      status: decision,
      ticketId: ticket.id,
      ...(decision === 'REJECTED' ? { ticketStatus: ticket.status } : {}),
    });
  } catch (err) {
    if (err.status === 400) return res.status(400).json({ error: err.message });
    if (err.status === 409) return res.status(409).json({ error: err.message });
    console.error(`[approvals] ${decision}:`, err.message);
    return res.status(500).json({ error: 'Erreur serveur' });
  }
}

// POST /api/approvals/:token/approve — approuver la demande (commentaire facultatif)
router.post('/:token/approve', (req, res) => handleDecision(req, res, 'APPROVED'));

// POST /api/approvals/:token/reject — refuser (commentaire obligatoire)
router.post('/:token/reject', (req, res) => handleDecision(req, res, 'REJECTED'));

module.exports = router;

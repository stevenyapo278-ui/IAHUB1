const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const prisma = require('../prismaClient');
const { touchTicket } = require('./ticketTouch');
const { fetchMessageAttachments } = require('./emailPoller');

const { getActiveProviders, callProviderWithFallback } = require('./mailAnalyzer');

const GENERIC_IMAGE_NAME = /^(image|img|photo)\d*\.(png|jpe?g|gif|bmp)$/i;
const ATTACHMENT_MENTION_KEYWORDS = /capture|screenshot|écran|piece jointe|pièce jointe|ci-joint|photo du|voir le fichier|en attache/i;

const ATTACHMENTS_DIR = path.join(process.cwd(), 'uploads', 'attachments');

function ensureAttachmentsDir() {
  if (!fs.existsSync(ATTACHMENTS_DIR)) {
    fs.mkdirSync(ATTACHMENTS_DIR, { recursive: true });
  }
}

function looksLikeGenericSignatureImage(attachment, bodyText) {
  return GENERIC_IMAGE_NAME.test(attachment.name || '') && !ATTACHMENT_MENTION_KEYWORDS.test(bodyText || '');
}

async function filterOutSignatureImages(attachments, bodyText) {
  const inlineImages = attachments.filter((a) => a.isInline && a.contentType?.startsWith('image/'));
  if (inlineImages.length === 0) return attachments;

  const genericFiltered = attachments.filter(
    (a) => !inlineImages.includes(a) || !looksLikeGenericSignatureImage(a, bodyText)
  );
  const remainingInlineImages = inlineImages.filter((a) => genericFiltered.includes(a));
  if (remainingInlineImages.length === 0) return genericFiltered;

  const providers = await getActiveProviders();
  if (providers.length === 0) return genericFiltered;

  const { getPrompt } = require('./promptTemplates');
  const prompt = await getPrompt('filterOutSignatureImages', {
    bodyText: (bodyText || '').substring(0, 500),
    imagesList: remainingInlineImages.map((a, i) => `${i}. nom="${a.name}", type="${a.contentType}", taille=${a.size} octets`).join('\n'),
  });

  try {
    const raw = await callProviderWithFallback(providers, prompt, 'email', { source: 'attachmentAnalysis' });
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(jsonMatch ? jsonMatch[0] : raw);
    const signatureIndexes = new Set(
      (parsed.results || []).filter((r) => r.isSignatureLogo).map((r) => r.index)
    );
    const signatureAttachments = new Set(remainingInlineImages.filter((_, i) => signatureIndexes.has(i)));
    return genericFiltered.filter((a) => !signatureAttachments.has(a));
  } catch {
    return genericFiltered;
  }
}

function hashContent(base64) {
  return crypto.createHash('sha256').update(base64, 'base64').digest('hex');
}

// Plus de upload GLPI : les pièces jointes restent en local
async function uploadPendingAttachments() {
  return [];
}

async function saveAttachmentLocally({ ticketId, filename, mimeType, contentBytes, contentHash, incomingEmailId }) {
  ensureAttachmentsDir();
  const safeName = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${filename.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
  const filepath = path.join(ATTACHMENTS_DIR, safeName);
  const buffer = Buffer.from(contentBytes, 'base64');
  fs.writeFileSync(filepath, buffer);
  const created = await prisma.ticketAttachment.create({
    data: {
      ticketId,
      filename,
      mimeType: mimeType || null,
      source: 'INCOMING_EMAIL',
      incomingEmailId: incomingEmailId || null,
      contentHash: contentHash || null,
      localFilepath: filepath,
    },
  });
  if (ticketId) await touchTicket(ticketId, prisma);
  // Extraction du texte + OCR Vision puis indexation RAG de la PJ (fire-and-forget) :
  // le contenu des fichiers joints devient interrogeable comme celui du mail.
  // require paresseux : évite un cycle d'imports au chargement du module.
  setImmediate(() => {
    const { indexTicketAttachment } = require('./attachmentIndexer');
    indexTicketAttachment(created.id).catch((err) =>
      console.warn(`[emailAttachmentProcessor] indexation PJ ${created.id} échouée:`, err.message)
    );
  });
  return created;
}

async function processIncomingAttachments({ account, graphMessageId, incomingEmailId, ticketId, simulatedAttachments, bodyText }) {
  const isSimulated = typeof graphMessageId === 'string' && graphMessageId.startsWith('SIM-');
  if (simulatedAttachments || isSimulated) return { saved: [], cidMap: {} };

  const rawAttachments = await fetchMessageAttachments(account, graphMessageId);
  const filtered = await filterOutSignatureImages(rawAttachments, bodyText);
  const whereClause = ticketId ? { ticketId } : (incomingEmailId ? { incomingEmailId } : null);
  const existingHashes = new Set(
    whereClause
      ? (await prisma.ticketAttachment.findMany({ where: whereClause, select: { contentHash: true } }))
          .map((a) => a.contentHash).filter(Boolean)
      : []
  );
  const saved = [];
  const cidMap = {};

  for (const att of filtered) {
    const contentHash = hashContent(att.contentBytes);
    let created;
    if (!existingHashes.has(contentHash)) {
      created = await saveAttachmentLocally({
        ticketId: ticketId || null,
        filename: att.name,
        mimeType: att.contentType,
        contentBytes: att.contentBytes,
        contentHash,
        incomingEmailId: incomingEmailId || null,
      });
      existingHashes.add(contentHash);
      if (created) saved.push(created);
    } else {
      created = await prisma.ticketAttachment.findFirst({
        where: whereClause ? { ...whereClause, contentHash } : { contentHash },
      });
      if (created) saved.push(created);
    }

    if (created && created.localFilepath) {
      const filenameOnDisk = path.basename(created.localFilepath);
      const publicUrl = `/uploads/attachments/${filenameOnDisk}`;

      if (att.contentId) {
        const cleanCid = att.contentId.replace(/^<|>$/g, '');
        cidMap[cleanCid] = publicUrl;
        cidMap[att.contentId] = publicUrl;
      }
      if (att.name) {
        cidMap[att.name] = publicUrl;
      }
    }
  }
  return { saved, cidMap };
}

module.exports = { processIncomingAttachments, uploadPendingAttachments };

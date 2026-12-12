// ── Résolution du lieu d'un demandeur (tickets créés sans lieu explicite) ───
// Utilisé par la soumission des formulaires : la base de production contient
// déjà les associations demandeur ↔ lieu (RequesterLocation, vue « Lieux ») et
// la liste des lieux GLPI. Règles de robustesse :
//   1. un lieu explicitement choisi par l'administrateur (formulaire) gagne toujours ;
//   2. un seul lien demandeur ↔ lieu actif est retenu ;
//   3. plusieurs liens = ambiguïté → on ne devine JAMAIS (retour vide + flag) ;
//   4. sans lien, on compare strictement l'e-mail + le nom du demandeur aux lieux
//      actifs en base (même détecteur que le pipeline e-mail) ;
//   5. si une détection réussit, elle enrichit RequesterLocation pour les
//      prochaines demandes (comme le pipeline e-mail).
// Aucune invention : le nom retourné provient toujours de la table Location.
const prisma = require('../prismaClient');
const {
  detectLocationFromSender,
  resolveLocationFromRequesterLinks,
} = require('./locationDetector');

const EMPTY = { locationId: null, locationName: null, matchedOn: null, ambiguous: false };

/**
 * @param {{ email?: string, fullName?: string }} requester
 * @returns {Promise<{locationId:number|null, locationName:string|null, matchedOn:string|null, ambiguous:boolean}>}
 */
async function resolveRequesterLocation({ email, fullName } = {}) {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  if (!normalizedEmail) return { ...EMPTY, matchedOn: 'no_requester_email' };

  // 1) Association demandeur ↔ lieu (saisie dans la vue Lieux / apprise par le pipeline e-mail)
  let links = [];
  try {
    links = await prisma.requesterLocation.findMany({
      where: { email: normalizedEmail, location: { isActive: true } },
      select: {
        locationId: true,
        location: { select: { id: true, name: true, completename: true } },
      },
    });
  } catch (err) {
    console.error('[requesterLocation] Lecture des liens impossible:', err.message);
  }

  const fromLink = resolveLocationFromRequesterLinks(links);
  if (fromLink) return { ...fromLink, ambiguous: false };
  // Plusieurs lieux distincts : la base est explicite, on ne devine pas.
  if (links.length > 0) return { ...EMPTY, matchedOn: 'requester_link_ambiguous', ambiguous: true };

  // 2) Détection stricte e-mail + nom contre la table Location
  let detected = null;
  try {
    const locations = await prisma.location.findMany({
      where: { isActive: true },
      select: { id: true, name: true, completename: true },
    });
    detected = detectLocationFromSender({
      fromEmail: normalizedEmail,
      fromName: fullName || '',
      signatureText: '',
      locations,
    });
  } catch (err) {
    console.error('[requesterLocation] Détection impossible:', err.message);
    return { ...EMPTY };
  }
  if (!detected) return { ...EMPTY };

  // 3) Apprentissage : la détection alimente la base pour les prochaines demandes.
  try {
    await prisma.requesterLocation.upsert({
      where: { email_locationId: { email: normalizedEmail, locationId: detected.locationId } },
      update: { lastUsedAt: new Date(), assignmentCount: { increment: 1 } },
      create: { email: normalizedEmail, locationId: detected.locationId },
    });
  } catch { /* best effort : ne bloque jamais la soumission */ }

  return { ...detected, ambiguous: false };
}

module.exports = { resolveRequesterLocation };

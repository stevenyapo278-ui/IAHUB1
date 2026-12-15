#!/usr/bin/env node
/**
 * seedDemoTrips.js — jeu de données de démonstration pour la vue « Sorties ».
 * ─────────────────────────────────────────────────────────────────────────
 * Injecte en local des lieux d'Abidjan avec de vraies coordonnées GPS, puis,
 * en option, un ticket de démonstration par lieu pour tester l'optimisation
 * d'itinéraire. Script idempotent : relançable sans créer de doublons.
 *
 * Usage (depuis erp-backend/) :
 *   node scripts/seedDemoTrips.js            # lieux géolocalisés seulement
 *   node scripts/seedDemoTrips.js --tickets  # + un ticket [DÉMO SORTIE] par lieu
 *   node scripts/seedDemoTrips.js --clean    # supprime tickets et lieux de démo
 *
 * Les coordonnées sont approximatives (centres de communes) : suffisant pour
 * tester l'ordre de visite, pas pour un relevé géographique précis.
 */

const prisma = require('../src/prismaClient');

const DEMO_TAG = 'DEMO';
const TICKET_PREFIX = '[DÉMO SORTIE]';

// Centres approximatifs des communes d'Abidjan + points logistiques.
const DEMO_LOCATIONS = [
  { name: 'Dépôt Logistique', town: 'Abidjan', address: 'Zone portuaire, Vridi', latitude: 5.2920, longitude: -4.0030 },
  { name: 'Siège Abidjan', town: 'Abidjan', address: 'Plateau, Avenue Delafosse', latitude: 5.3235, longitude: -4.0210 },
  { name: 'Agence Cocody', town: 'Abidjan', address: 'Cocody, Riviera 2', latitude: 5.3599, longitude: -3.9860 },
  { name: 'Agence Marcory', town: 'Abidjan', address: 'Marcory, Boulevard VGE', latitude: 5.3010, longitude: -3.9910 },
  { name: 'Agence Treichville', town: 'Abidjan', address: 'Treichville, Avenue 21', latitude: 5.2930, longitude: -4.0110 },
  { name: 'Agence Yopougon', town: 'Abidjan', address: 'Yopougon, Niangon', latitude: 5.3364, longitude: -4.0846 },
  { name: 'Agence Adjamé', town: 'Abidjan', address: 'Adjamé, Gare routière', latitude: 5.3540, longitude: -4.0230 },
  { name: 'Agence Abobo', town: 'Abidjan', address: 'Abobo, Gare', latitude: 5.4161, longitude: -4.0160 },
  { name: 'Agence Koumassi', town: 'Abidjan', address: 'Koumassi, Zone industrielle', latitude: 5.2950, longitude: -3.9500 },
  { name: 'Agence Port-Bouët', town: 'Abidjan', address: 'Port-Bouët, Vridi-Canal', latitude: 5.2500, longitude: -3.9300 },
  { name: 'Agence Bingerville', town: 'Bingerville', address: 'Bingerville, Centre', latitude: 5.3556, longitude: -3.8853 },
];

const TICKET_STATUSES = ['OPEN', 'NEW', 'PLANNED'];
const TICKET_PRIORITIES = ['P2', 'P3', 'P4'];

async function upsertLocation(entry) {
  const existing = await prisma.location.findFirst({
    where: { name: { equals: entry.name, mode: 'insensitive' } },
  });

  if (existing) {
    // Lieu déjà présent (ex. « Siège Abidjan ») : on complète uniquement les
    // coordonnées et l'adresse, sans écraser son tag ni son état actif.
    return prisma.location.update({
      where: { id: existing.id },
      data: {
        latitude: entry.latitude,
        longitude: entry.longitude,
        town: existing.town || entry.town,
        address: existing.address || entry.address,
        completename: existing.completename || `Côte d'Ivoire > ${entry.town} > ${entry.name}`,
      },
    });
  }

  return prisma.location.create({
    data: {
      name: entry.name,
      completename: `Côte d'Ivoire > ${entry.town} > ${entry.name}`,
      town: entry.town,
      country: "Côte d'Ivoire",
      address: entry.address,
      isCustom: true,
      isActive: true,
      tag: DEMO_TAG,
      latitude: entry.latitude,
      longitude: entry.longitude,
    },
  });
}

async function seedTickets() {
  const requester = await prisma.user.findFirst({
    where: { isActive: true, role: 'REQUESTER' },
    select: { id: true },
  }) || await prisma.user.findFirst({ where: { isActive: true }, select: { id: true } });

  let created = 0;
  let skipped = 0;

  for (let index = 0; index < DEMO_LOCATIONS.length; index += 1) {
    const entry = DEMO_LOCATIONS[index];
    const location = await prisma.location.findFirst({
      where: { name: { equals: entry.name, mode: 'insensitive' } },
      select: { id: true, name: true },
    });
    if (!location) continue;

    const title = `${TICKET_PREFIX} Intervention — ${location.name}`;
    const existing = await prisma.ticket.findFirst({ where: { title }, select: { id: true } });
    if (existing) {
      skipped += 1;
      continue;
    }

    await prisma.ticket.create({
      data: {
        title,
        content: `Ticket de démonstration créé par scripts/seedDemoTrips.js pour tester la planification de sortie.\nLieu : ${location.name}.\nSuppression : node scripts/seedDemoTrips.js --clean`,
        status: TICKET_STATUSES[index % TICKET_STATUSES.length],
        priority: TICKET_PRIORITIES[index % TICKET_PRIORITIES.length],
        locationId: location.id,
        locationName: location.name,
        requesterId: requester?.id || null,
      },
    });
    created += 1;
  }

  return { created, skipped };
}

async function cleanDemoData() {
  const tickets = await prisma.ticket.deleteMany({
    where: { title: { startsWith: TICKET_PREFIX } },
  });

  const demoLocations = await prisma.location.findMany({
    where: { tag: DEMO_TAG },
    select: { id: true, name: true },
  });

  let deletedLocations = 0;
  for (const location of demoLocations) {
    const ticketsLeft = await prisma.ticket.count({ where: { locationId: location.id } });
    if (ticketsLeft > 0) continue;
    try {
      await prisma.location.delete({ where: { id: location.id } });
      deletedLocations += 1;
    } catch {
      // Un demandeur ou un actif est encore rattaché : on laisse le lieu en place.
    }
  }

  return { tickets: tickets.count, locations: deletedLocations };
}

async function main() {
  const args = new Set(process.argv.slice(2));

  if (args.has('--clean')) {
    const result = await cleanDemoData();
    console.log(`🧹 Nettoyage : ${result.tickets} ticket(s) et ${result.locations} lieu(x) de démo supprimés.`);
    return;
  }

  let updated = 0;
  for (const entry of DEMO_LOCATIONS) {
    const location = await upsertLocation(entry);
    updated += 1;
    console.log(`📍 ${location.name.padEnd(22)} ${entry.latitude.toFixed(4)}, ${entry.longitude.toFixed(4)}`);
  }

  console.log(`\n✅ ${updated} lieu(x) géolocalisé(s) prêt(s) pour la vue Sorties.`);

  if (args.has('--tickets')) {
    const result = await seedTickets();
    console.log(`🎫 Tickets de démo : ${result.created} créé(s), ${result.skipped} déjà présent(s).`);
  } else {
    console.log('ℹ️  Ajoutez --tickets pour créer un ticket de démonstration par lieu.');
  }

  console.log('\n➡️  Ouvrez /sorties, cochez les tickets puis choisissez « Dépôt Logistique » comme point de départ.');
}

main()
  .catch((error) => {
    console.error('❌', error.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

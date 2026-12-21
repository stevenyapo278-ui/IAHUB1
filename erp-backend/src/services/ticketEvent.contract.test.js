// Test de contrat : toute valeur de type passée en dur à logEvent() doit
// exister dans l'énumération Prisma TicketEventType. Un oubli (valeur utilisée
// par le code mais absente de l'enum) fait échouer le traitement des emails
// entrants en production (rollback de la transaction).
const fs = require('fs');
const path = require('path');

const SRC_DIR = path.join(__dirname, '..');
const SCHEMA_PATH = path.join(__dirname, '../../prisma/schema.prisma');

function walkJsFiles(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkJsFiles(full, acc);
    else if (entry.name.endsWith('.js') && !entry.name.endsWith('.test.js')) acc.push(full);
  }
  return acc;
}

function schemaTicketEventTypes() {
  const schema = fs.readFileSync(SCHEMA_PATH, 'utf8');
  const match = schema.match(/enum TicketEventType \{([\s\S]*?)^\}/m);
  if (!match) throw new Error('enum TicketEventType introuvable dans schema.prisma');
  return new Set(
    match[1]
      .split('\n')
      .map((line) => line.replace(/\/\/.*$/, '').trim())
      .filter((line) => /^[A-Z][A-Z0-9_]*$/.test(line))
  );
}

function usedLogEventTypes() {
  const used = new Map();
  const re = /logEvent\([^,]+,\s*['"]([A-Z][A-Z0-9_]*)['"]/g;
  for (const file of walkJsFiles(SRC_DIR)) {
    const content = fs.readFileSync(file, 'utf8');
    let m;
    while ((m = re.exec(content)) !== null) {
      const type = m[1];
      if (!used.has(type)) used.set(type, path.relative(SRC_DIR, file));
    }
  }
  return used;
}

describe('contrat TicketEventType', () => {
  it('toutes les valeurs de logEvent existent dans l’énumération Prisma', () => {
    const declared = schemaTicketEventTypes();
    const missing = [];
    for (const [type, file] of usedLogEventTypes()) {
      if (!declared.has(type)) missing.push(`${type} (${file})`);
    }
    expect(missing).toEqual([]);
  });
});

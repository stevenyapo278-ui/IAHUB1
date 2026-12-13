#!/usr/bin/env node
/**
 * release.js — outil de versionnement et de journal des nouveautés.
 * ─────────────────────────────────────────────────────────────────
 * Source de vérité : `erp-backend/src/data/releases.json`.
 *
 * Commandes :
 *   node scripts/release.js new <version> <titre>   Ajoute une release (à compléter)
 *   node scripts/release.js sync                    Aligne les package.json + régénère CHANGELOG.md
 *   node scripts/release.js check                   Vérifie la cohérence (utilisé par la CI)
 *   node scripts/release.js show                    Affiche la version courante
 *
 * Voir AGENTS.md § « Versionnement et nouveautés ».
 */

const fs = require('fs');
const path = require('path');
const { isValidVersion, compareVersions } = require('../src/utils/versionCompare');
const { assertValidReleases, HIGHLIGHT_TYPES } = require('../src/services/releases');

const ROOT = path.resolve(__dirname, '..', '..');
const RELEASES_FILE = path.join(ROOT, 'erp-backend', 'src', 'data', 'releases.json');
const CHANGELOG_FILE = path.join(ROOT, 'CHANGELOG.md');
const PACKAGE_FILES = [
    path.join(ROOT, 'package.json'),
    path.join(ROOT, 'erp-backend', 'package.json'),
    path.join(ROOT, 'erp-frontend', 'package.json'),
];
const LOCK_FILES = [
    path.join(ROOT, 'package-lock.json'),
    path.join(ROOT, 'erp-backend', 'package-lock.json'),
    path.join(ROOT, 'erp-frontend', 'package-lock.json'),
];

const TYPE_LABELS = {
    feat: 'Nouveautés',
    improve: 'Améliorations',
    fix: 'Corrections',
    security: 'Sécurité',
};

function readJson(file) {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, data) {
    fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function readReleases() {
    const data = readJson(RELEASES_FILE);
    assertValidReleases(data);
    return data;
}

/** Rend le CHANGELOG.md à partir du journal structuré. */
function renderChangelog(data) {
    const lines = [
        '# Journal des modifications',
        '',
        '<!-- Fichier généré par `npm run release:sync` depuis erp-backend/src/data/releases.json.',
        '     Ne pas éditer à la main : modifier le JSON puis relancer la commande. -->',
        '',
    ];

    data.releases.forEach((release) => {
        lines.push(`## ${release.version} — ${release.date}`, '');
        lines.push(`**${release.title}**`, '');
        if (release.summary) lines.push(release.summary, '');

        HIGHLIGHT_TYPES.forEach((type) => {
            const items = release.highlights.filter((highlight) => highlight.type === type);
            if (items.length === 0) return;
            lines.push(`### ${TYPE_LABELS[type]}`, '');
            items.forEach((item) => lines.push(`- ${item.text}`));
            lines.push('');
        });
    });

    return `${lines.join('\n').trimEnd()}\n`;
}

function syncPackages(version) {
    PACKAGE_FILES.forEach((file) => {
        const pkg = readJson(file);
        if (pkg.version === version) return;
        pkg.version = version;
        writeJson(file, pkg);
        console.log(`  version → ${version}  (${path.relative(ROOT, file)})`);
    });

    // Les lockfiles portent aussi la version du paquet racine : on les aligne pour
    // que `npm ci` et les outils d'inventaire (SBOM) rapportent la bonne version.
    LOCK_FILES.forEach((file) => {
        if (!fs.existsSync(file)) return;
        const lock = readJson(file);
        let changed = false;
        if (lock.version !== version) {
            lock.version = version;
            changed = true;
        }
        if (lock.packages?.[''] && lock.packages[''].version !== version) {
            lock.packages[''].version = version;
            changed = true;
        }
        if (!changed) return;
        writeJson(file, lock);
        console.log(`  lockfile → ${version}  (${path.relative(ROOT, file)})`);
    });
}

function syncChangelog(data) {
    const expected = renderChangelog(data);
    const current = fs.existsSync(CHANGELOG_FILE) ? fs.readFileSync(CHANGELOG_FILE, 'utf8') : '';
    if (current === expected) return false;
    fs.writeFileSync(CHANGELOG_FILE, expected, 'utf8');
    return true;
}

// ── Commandes ────────────────────────────────────────────────────────────────

function commandShow() {
    const data = readReleases();
    console.log(`Version courante : ${data.currentVersion}`);
    console.log(`Releases connues : ${data.releases.map((release) => release.version).join(', ')}`);
}

function commandSync() {
    const data = readReleases();
    console.log(`Synchronisation sur la version ${data.currentVersion}…`);
    syncPackages(data.currentVersion);
    const changed = syncChangelog(data);
    console.log(changed ? '  CHANGELOG.md régénéré.' : '  CHANGELOG.md déjà à jour.');
    console.log('OK');
}

function commandNew(version, title) {
    if (!isValidVersion(version)) {
        throw new Error(`Version invalide : « ${version} » (format MAJOR.MINOR.PATCH)`);
    }
    if (!title || !title.trim()) {
        throw new Error('Titre de release requis');
    }
    const data = readJson(RELEASES_FILE);
    if (data.releases.some((release) => release.version === version)) {
        throw new Error(`La version ${version} existe déjà`);
    }
    const previous = data.releases[0];
    if (previous && compareVersions(version, previous.version) <= 0) {
        throw new Error(`La version ${version} doit être supérieure à ${previous.version}`);
    }

    data.releases.unshift({
        version,
        date: new Date().toISOString().slice(0, 10),
        title: title.trim(),
        summary: '',
        highlights: [{ type: 'feat', text: 'À compléter : décrire la nouveauté visible par les utilisateurs.' }],
    });
    data.currentVersion = version;
    writeJson(RELEASES_FILE, data);
    console.log(`Release ${version} ajoutée à ${path.relative(ROOT, RELEASES_FILE)}.`);
    console.log('Complétez les « highlights » puis lancez : npm run release:sync');
}

function commandCheck() {
    const errors = [];
    let data;
    try {
        data = readReleases();
    } catch (err) {
        console.error(`✗ releases.json invalide : ${err.message}`);
        process.exit(1);
    }

    // package.json alignés sur la version courante
    PACKAGE_FILES.forEach((file) => {
        const pkg = readJson(file);
        if (pkg.version !== data.currentVersion) {
            errors.push(
                `${path.relative(ROOT, file)} est en ${pkg.version} alors que la version courante est ${data.currentVersion} `
                + '→ lancer `npm run release:sync`'
            );
        }
    });

    // lockfiles alignés
    LOCK_FILES.forEach((file) => {
        if (!fs.existsSync(file)) return;
        const lock = readJson(file);
        if (lock.version !== data.currentVersion || lock.packages?.['']?.version !== data.currentVersion) {
            errors.push(`${path.relative(ROOT, file)} n'est pas à jour → lancer \`npm run release:sync\``);
        }
    });

    // CHANGELOG.md à jour
    const expected = renderChangelog(data);
    const current = fs.existsSync(CHANGELOG_FILE) ? fs.readFileSync(CHANGELOG_FILE, 'utf8') : '';
    if (current !== expected) {
        errors.push('CHANGELOG.md n\'est pas à jour → lancer `npm run release:sync`');
    }

    if (errors.length > 0) {
        errors.forEach((error) => console.error(`✗ ${error}`));
        process.exit(1);
    }
    console.log(`✓ Versionnement cohérent (${data.currentVersion}, ${data.releases.length} releases)`);
}

// ── Point d'entrée ───────────────────────────────────────────────────────────

function main() {
    const [command, ...args] = process.argv.slice(2);
    switch (command) {
        case 'new':
            return commandNew(args[0], args.slice(1).join(' '));
        case 'sync':
            return commandSync();
        case 'check':
            return commandCheck();
        case 'show':
            return commandShow();
        default:
            console.log('Usage : node scripts/release.js <new <version> <titre> | sync | check | show>');
            process.exit(command ? 1 : 0);
    }
}

try {
    main();
} catch (err) {
    console.error(`✗ ${err.message}`);
    process.exit(1);
}

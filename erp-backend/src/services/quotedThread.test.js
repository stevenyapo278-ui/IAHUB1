// Reconstitution du fil cité dans un e-mail : Outlook (« De : … Envoyé : … »),
// Gmail (« Le … a écrit : ») et citations brutes (« > … »). On vérifie le
// découpage en tours, la déduplication avec l'historique et le rendu du prompt.

jest.mock('../prismaClient', () => ({
  promptTemplate: { findUnique: jest.fn().mockResolvedValue(null) },
}));

const {
  splitQuotedThread,
  formatQuotedHistory,
  buildQuotedThreadContext,
  parseAttribution,
} = require('./quotedThread');
const { getPrompt } = require('./promptTemplates');

describe('splitQuotedThread — blocs Outlook', () => {
  const OUTLOOK = `Bonjour,

C'est résolu, merci.

Cordialement,
Jean

-----Message d'origine-----
De : Support Prosuma <support@prosuma.ci>
Envoyé : lundi 8 décembre 2026 09:12
À : Jean Dupont <jean@x.ci>
Objet : RE: [Ticket #42] Panne Outlook

Bonjour Jean,

Avez-vous toujours le problème ?

Cordialement,
Support

De : Jean Dupont <jean@x.ci>
Envoyé : dimanche 7 décembre 2026 18:40
À : support@prosuma.ci
Objet : Panne Outlook

Je n'arrive pas à me connecter.`;

  it('sépare la réponse actuelle des messages cités', () => {
    const { ownBody, turns } = splitQuotedThread(OUTLOOK);

    expect(ownBody).toContain("C'est résolu");
    expect(ownBody).not.toContain('Avez-vous toujours');
    expect(turns).toHaveLength(2);

    expect(turns[0]).toMatchObject({
      author: 'Support Prosuma',
      email: 'support@prosuma.ci',
      date: 'lundi 8 décembre 2026 09:12',
    });
    expect(turns[0].body).toContain('Avez-vous toujours le problème');

    expect(turns[1]).toMatchObject({ author: 'Jean Dupont', email: 'jean@x.ci' });
    expect(turns[1].body).toContain("Je n'arrive pas à me connecter");
  });

  it('ne confond pas une phrase « De : mon côté… » avec un en-tête', () => {
    const { turns, ownBody } = splitQuotedThread('De : mon côté, tout va bien.\nMerci');
    expect(turns).toHaveLength(0);
    expect(ownBody).toContain('De : mon côté');
  });
});

describe('splitQuotedThread — attributions Gmail', () => {
  it('extrait auteur et date de « Le … a écrit : »', () => {
    const text = `Oui c'est bon, merci.

Le lun. 8 déc. 2026 à 09:12, Support Prosuma <support@prosuma.ci> a écrit :
> Bonjour,
> Avez-vous toujours le problème ?

--
Jean`;
    const { ownBody, turns } = splitQuotedThread(text);

    expect(ownBody).toContain("Oui c'est bon");
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({
      author: 'Support Prosuma',
      email: 'support@prosuma.ci',
      date: 'lun. 8 déc. 2026 à 09:12',
    });
    expect(turns[0].body).toBe('Bonjour,\nAvez-vous toujours le problème ?');
  });

  it('gère le format anglais « On … wrote: »', () => {
    const text = `Thanks, fixed.

On Mon, Dec 8, 2026 at 9:12 AM Support Prosuma <support@prosuma.ci> wrote:
> Is the problem still there?`;
    const { turns } = splitQuotedThread(text);
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ author: 'Support Prosuma', email: 'support@prosuma.ci' });
    expect(turns[0].body).toBe('Is the problem still there?');
  });

  it('parseAttribution isole le nom du préfixe de date', () => {
    expect(parseAttribution('Le 8 déc. 2026 à 09:12, Jean Dupont <jean@x.ci> a écrit :'))
      .toMatchObject({ author: 'Jean Dupont', email: 'jean@x.ci' });
  });
});

describe('splitQuotedThread — citations brutes', () => {
  it('regroupe les lignes « > » en un seul tour', () => {
    const { ownBody, turns } = splitQuotedThread('Ma réponse\n\n> ancien message\n> deuxième ligne');
    expect(ownBody).toBe('Ma réponse');
    expect(turns).toHaveLength(1);
    expect(turns[0].body).toBe('ancien message\ndeuxième ligne');
    expect(turns[0].author).toBeNull();
  });
});

describe('buildQuotedThreadContext', () => {
  const TEXT = `C'est résolu.

De : Support <support@x.ci>
Envoyé : lundi 8 décembre 2026 09:12
Objet : RE: Ticket

Avez-vous toujours le problème ?`;

  it('déduplique les tours déjà présents dans l\'historique du ticket', () => {
    const all = buildQuotedThreadContext({ text: TEXT });
    expect(all.turns).toHaveLength(1);

    const deduped = buildQuotedThreadContext({
      text: TEXT,
      existingBodies: ['Bonjour, Avez-vous toujours le problème ? Merci'],
    });
    expect(deduped.turns).toHaveLength(0);
    expect(deduped.text).toBe('');
  });

  it('accepte du HTML quand le texte brut n\'est pas fourni', () => {
    const html = '<div>C\'est résolu.</div><div>De : Support &lt;support@x.ci&gt;</div>'
      + '<div>Envoyé : lundi 8 décembre 2026 09:12</div><div>Objet : RE: Ticket</div>'
      + '<div>Avez-vous toujours le problème ?</div>';
    const result = buildQuotedThreadContext({ html });
    expect(result.turns).toHaveLength(1);
    expect(result.text).toContain('[Cité — Support');
  });
});

describe('formatQuotedHistory', () => {
  it('présente les tours du plus ancien au plus récent', () => {
    const formatted = formatQuotedHistory([
      { author: 'Récent', body: 'message récent' },
      { author: 'Ancien', body: 'message ancien' },
    ]);
    expect(formatted.indexOf('[Cité — Ancien]')).toBeLessThan(formatted.indexOf('[Cité — Récent]'));
  });

  it('tronque les corps trop longs et retourne une chaîne vide sans tour', () => {
    const long = formatQuotedHistory([{ author: 'A', body: 'x'.repeat(900) }], { maxBody: 120 });
    expect(long.length).toBeLessThan(200);
    expect(formatQuotedHistory([])).toBe('');
  });
});

describe('prompt analyzeIntent', () => {
  it('injecte le fil cité et retire le placeholder', async () => {
    const prompt = await getPrompt('analyzeIntent', {
      ticketTitle: 'Panne Outlook',
      ticketSummary: 'Connexion impossible',
      historyText: '[Demandeur] ça ne marche pas',
      quotedHistoryText: '[Cité — Support — 08/12/2026] Avez-vous toujours le problème ?',
      subject: 'RE: Panne Outlook',
      body: 'Oui c\'est résolu',
      recentRejections: 'Aucun rejet récent sur ce ticket.',
      senderName: 'Jean',
      senderRole: 'demandeur',
      senderIsRequester: 'oui',
      senderTeams: 'aucune',
    });

    expect(prompt).toContain('<quoted_history>');
    expect(prompt).toContain('[Cité — Support — 08/12/2026] Avez-vous toujours le problème ?');
    expect(prompt).not.toContain('{{quotedHistoryText}}');
  });
});

const { isInterventionReportContent } = require('./interventionReport');

describe('isInterventionReportContent — détection de repli des rapports d\'intervention', () => {
  it('détecte le HTML produit par le bouton « Rapport d\'intervention »', () => {
    const html = '<p><strong>Constat :</strong> écran noir</p><p><strong>Action :</strong> remplacement</p>';
    expect(isInterventionReportContent(html)).toBe(true);
  });

  it('détecte un ancien rapport en texte brut', () => {
    const text = 'Constat : écran noir\nCause : alimentation\nRésultat : OK';
    expect(isInterventionReportContent(text)).toBe(true);
  });

  it('ne marque pas un suivi ordinaire avec un seul libellé isolé', () => {
    expect(isInterventionReportContent('<p><strong>Action :</strong> relance client</p>')).toBe(false);
    expect(isInterventionReportContent('Action : rappeler le client')).toBe(false);
    expect(isInterventionReportContent('RAS, ticket résolu')).toBe(false);
    expect(isInterventionReportContent('')).toBe(false);
    expect(isInterventionReportContent(null)).toBe(false);
  });
});

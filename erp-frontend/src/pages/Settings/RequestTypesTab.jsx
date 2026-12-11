import ReportingFormsSection from './ReportingFormsSection';

// Paramètres > Types de demande.
// Même éditeur que les demandes de reporting (sections, champs, conditions,
// affectation automatique du ticket, validation hiérarchique) mais les
// formulaires créés ici portent kind = REQUEST : ils apparaissent dans la
// rubrique « Demandes » du menu, pas dans « Demande reporting ».
export default function RequestTypesTab() {
  return <ReportingFormsSection kind="REQUEST" />;
}

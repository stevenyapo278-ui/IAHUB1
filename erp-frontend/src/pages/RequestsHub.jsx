import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { FileText, KeyRound, ChevronRight, Loader2 } from 'lucide-react';
import api from '../api/client';

// Point d'entrée unique du menu « Demandes » : deux volets côte à côte.
// - à gauche : demandes de reporting (formulaires historiques, kind = REPORTING)
// - à droite  : demandes d'accès (kind = REQUEST)
// Chaque volet ouvre la page de formulaire existante — aucune donnée ni URL de
// formulaire n'est modifiée, seuls les deux anciens menus sont regroupés ici.
const TILES = [
  {
    key: 'REPORTING',
    to: '/form-request',
    title: 'Demande de reporting',
    description: 'Demander un état, un rapport ou une extraction de données auprès des équipes.',
    icon: FileText,
    accent: 'emerald',
  },
  {
    key: 'REQUEST',
    to: '/requests',
    title: "Demande d'accès",
    description: 'Demander la création d’un compte ou l’accès à une application, un dossier ou un service.',
    icon: KeyRound,
    accent: 'indigo',
  },
];

const ACCENTS = {
  emerald: {
    icon: 'bg-emerald-500/10 text-emerald-600',
    border: 'hover:border-emerald-500/50 hover:shadow-emerald-500/10',
    glow: 'from-emerald-500/10',
    link: 'text-emerald-600',
  },
  indigo: {
    icon: 'bg-indigo-500/10 text-indigo-600',
    border: 'hover:border-indigo-500/50 hover:shadow-indigo-500/10',
    glow: 'from-indigo-500/10',
    link: 'text-indigo-600',
  },
};

export default function RequestsHub() {
  const navigate = useNavigate();
  const [counts, setCounts] = useState({});
  const [formNames, setFormNames] = useState({});
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      api.get('/form-requests', { params: { kind: 'REPORTING' } }).catch(() => ({ data: [] })),
      api.get('/form-requests', { params: { kind: 'REQUEST' } }).catch(() => ({ data: [] })),
    ]).then(([reporting, request]) => {
      if (cancelled) return;
      setCounts({
        REPORTING: Array.isArray(reporting.data) ? reporting.data.length : 0,
        REQUEST: Array.isArray(request.data) ? request.data.length : 0,
      });
      setFormNames({
        REPORTING: (reporting.data || []).map((f) => f.name),
        REQUEST: (request.data || []).map((f) => f.name),
      });
    }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  return (
    <div className="w-full px-4 sm:px-8 lg:px-12 py-8 sm:py-10 flex flex-col justify-center">
      <header className="text-center max-w-3xl mx-auto mb-8 sm:mb-10">
        <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-on-surface">Demandes</h1>
        <p className="text-sm sm:text-base text-on-surface-variant mt-2">
          Choisissez le type de demande à créer. Votre supérieur hiérarchique sera sollicité pour validation
          lorsque le formulaire l’exige.
        </p>
      </header>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 lg:gap-8 w-full">
        {TILES.map((tile, index) => {
          const Icon = tile.icon;
          const accent = ACCENTS[tile.accent];
          const count = counts[tile.key];
          const names = formNames[tile.key] || [];
          return (
            <motion.button
              key={tile.key}
              type="button"
              onClick={() => navigate(tile.to)}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: index * 0.06, duration: 0.25 }}
              className={`group relative overflow-hidden flex flex-col items-center justify-center text-center
                rounded-3xl border border-outline-variant/40 bg-surface p-8 sm:p-10 lg:p-12 min-h-[300px] sm:min-h-[360px]
                shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:shadow-xl ${accent.border}
                focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40`}
            >
              <span className={`pointer-events-none absolute -top-20 -right-20 w-64 h-64 rounded-full bg-gradient-to-br ${accent.glow} to-transparent`} />
              <span className="relative">
                <span className={`inline-flex p-4 rounded-3xl ${accent.icon}`}>
                  <Icon className="w-8 h-8 sm:w-9 sm:h-9" />
                </span>
              </span>
              <h2 className="relative text-lg sm:text-xl lg:text-2xl font-extrabold uppercase tracking-wide text-on-surface mt-5">
                {tile.title}
              </h2>
              <p className="relative text-sm sm:text-[15px] text-on-surface-variant mt-3 leading-relaxed max-w-md">
                {tile.description}
              </p>

              <div className="relative mt-6 flex flex-wrap items-center justify-center gap-1.5">
                {loading ? (
                  <span className="inline-flex items-center gap-1.5 text-xs text-on-surface-variant">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" /> Chargement…
                  </span>
                ) : count === 0 ? (
                  <span className="text-xs font-semibold text-amber-600 bg-amber-500/10 border border-amber-500/25 rounded-full px-3 py-1">
                    Aucun formulaire disponible pour le moment
                  </span>
                ) : (
                  <>
                    <span className="text-xs font-bold text-on-surface bg-surface-container-high border border-outline-variant/40 rounded-full px-3 py-1">
                      {count} formulaire{count > 1 ? 's' : ''}
                    </span>
                    {names.slice(0, 2).map((name) => (
                      <span key={name} className="text-xs text-on-surface-variant bg-surface-container-low border border-outline-variant/30 rounded-full px-3 py-1 truncate max-w-[15rem]">
                        {name}
                      </span>
                    ))}
                    {names.length > 2 && (
                      <span className="text-xs text-on-surface-variant">+{names.length - 2}</span>
                    )}
                  </>
                )}
              </div>

              <span className={`relative mt-8 inline-flex items-center gap-1.5 text-sm font-bold ${accent.link}`}>
                Ouvrir
                <ChevronRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" />
              </span>
            </motion.button>
          );
        })}
      </div>
    </div>
  );
}

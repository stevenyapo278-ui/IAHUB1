import { Suspense } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';

/**
 * Transition de page façon « HyperOS » : la vue sortante s'efface en se
 * contractant légèrement, la vue entrante se dévoile depuis la direction de
 * navigation (avant/arrière) avec une courbe rapide et fluide.
 *
 * Choix de performance :
 * - seules les propriétés composées (`transform`, `opacity`) sont animées :
 *   aucun `filter: blur()` plein écran, qui déclenche un repaint GPU coûteux
 *   et coupe les `backdrop-filter` des cartes en verre ;
 * - `mode="popLayout"` : la nouvelle page est montée immédiatement (ses effets
 *   de chargement de données démarrent sans attendre la fin de l'animation) ;
 * - `Suspense` local : le chunk d'une page non encore chargée affiche un
 *   squelette dans la zone de contenu, sans masquer la sidebar ni le header ;
 * - `useReducedMotion` : simple fondu sans déplacement ni échelle ;
 * - clé = pathname uniquement : les filtres / onglets en query string ne
 *   déclenchent pas de transition de page.
 */

const EASE_OUT = [0.22, 1, 0.36, 1];
const EASE_IN = [0.4, 0, 1, 1];

const pageVariants = {
  enter: (direction) => ({
    opacity: 0,
    x: direction > 0 ? 16 : -16,
    scale: 0.994,
  }),
  center: {
    opacity: 1,
    x: 0,
    scale: 1,
    transition: { duration: 0.26, ease: EASE_OUT },
  },
  exit: (direction) => ({
    opacity: 0,
    x: direction > 0 ? -10 : 10,
    scale: 0.994,
    transition: { duration: 0.14, ease: EASE_IN },
  }),
};

const reducedVariants = {
  enter: { opacity: 0 },
  center: { opacity: 1, transition: { duration: 0.12, ease: 'easeOut' } },
  exit: { opacity: 0, transition: { duration: 0.06, ease: 'easeIn' } },
};

/** Squelette affiché pendant le chargement du chunk d'une page (jamais plein écran). */
function PageSkeleton() {
  return (
    <div
      className="page-skeleton p-4 sm:p-6 lg:p-8 space-y-5"
      role="status"
      aria-busy="true"
      aria-label="Chargement de la page"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-2">
          <div className="page-skeleton-block h-6 w-48 rounded-xl" />
          <div className="page-skeleton-block h-3.5 w-72 max-w-[60vw] rounded-lg" />
        </div>
        <div className="page-skeleton-block h-9 w-28 rounded-xl" />
      </div>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="page-skeleton-block h-24 rounded-2xl" />
        ))}
      </div>
      <div className="page-skeleton-block h-[42vh] min-h-[260px] rounded-2xl" />
    </div>
  );
}

export default function PageTransition({ children }) {
  const location = useLocation();
  const navigationType = useNavigationType();
  const prefersReducedMotion = useReducedMotion();

  // POP = retour arrière (ou navigation historique) → la vue vient de la gauche.
  // PUSH / REPLACE = avancée → la vue vient de la droite.
  const direction = navigationType === 'POP' ? -1 : 1;
  const variants = prefersReducedMotion ? reducedVariants : pageVariants;

  return (
    <div className="page-transition-viewport relative flex-1 min-h-0 overflow-hidden">
      <AnimatePresence mode="popLayout" initial={false} custom={direction}>
        <motion.div
          key={location.pathname}
          custom={direction}
          variants={variants}
          initial="enter"
          animate="center"
          exit="exit"
          className="page-transition-layer absolute inset-0 overflow-y-auto overflow-x-hidden"
        >
          <Suspense fallback={<PageSkeleton />}>
            {children}
          </Suspense>
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

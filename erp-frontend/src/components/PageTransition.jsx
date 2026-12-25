import { forwardRef, useCallback, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';

/**
 * Transition de page façon « HyperOS » : la vue sortante s'efface en se
 * contractant légèrement avec un flou doux, la vue entrante se dévoile depuis
 * la direction de navigation (avant/arrière) avec une courbe rapide et fluide.
 *
 * - `mode="popLayout"` : la nouvelle page est montée immédiatement (ses effets
 *   de chargement de données démarrent sans attendre la fin de l'animation).
 * - `useReducedMotion` : simple fondu sans déplacement, flou ni échelle.
 * - La clé est le pathname uniquement : les changements de filtres / onglets
 *   en query string ne déclenchent pas de transition de page.
 */

const EASE_OUT = [0.22, 1, 0.36, 1];
const EASE_IN = [0.4, 0, 1, 1];

const pageVariants = {
  enter: (direction) => ({
    opacity: 0,
    x: direction > 0 ? 20 : -20,
    scale: 0.985,
    filter: 'blur(6px)',
  }),
  center: {
    opacity: 1,
    x: 0,
    scale: 1,
    filter: 'blur(0px)',
    transition: { duration: 0.38, ease: EASE_OUT },
  },
  exit: (direction) => ({
    opacity: 0,
    x: direction > 0 ? -14 : 14,
    scale: 0.985,
    filter: 'blur(8px)',
    transition: { duration: 0.22, ease: EASE_IN },
  }),
};

const reducedVariants = {
  enter: { opacity: 0 },
  center: { opacity: 1, transition: { duration: 0.14, ease: 'easeOut' } },
  exit: { opacity: 0, transition: { duration: 0.08, ease: 'easeIn' } },
};

// Framer Motion applique `filter: blur(0px)` en style inline à la fin de
// l'animation. Or un filtre non `none` crée un « backdrop root » et couperait
// le backdrop-filter des cartes en verre à l'intérieur. On retire donc le filtre
// inline dès la fin de l'animation pour rendre la main au CSS (`filter: none`).
const PageLayer = forwardRef(function PageLayer({ children, onAnimationComplete, ...props }, forwardedRef) {
  const localRef = useRef(null);
  const setRefs = useCallback((node) => {
    localRef.current = node;
    if (typeof forwardedRef === 'function') forwardedRef(node);
    else if (forwardedRef) forwardedRef.current = node;
  }, [forwardedRef]);

  return (
    <motion.div
      ref={setRefs}
      {...props}
      onAnimationComplete={() => {
        if (localRef.current) localRef.current.style.filter = '';
        if (typeof onAnimationComplete === 'function') onAnimationComplete();
      }}
    >
      {children}
    </motion.div>
  );
});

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
        <PageLayer
          key={location.pathname}
          custom={direction}
          variants={variants}
          initial="enter"
          animate="center"
          exit="exit"
          className="page-transition-layer absolute inset-0 overflow-y-auto overflow-x-hidden"
        >
          {children}
        </PageLayer>
      </AnimatePresence>
    </div>
  );
}

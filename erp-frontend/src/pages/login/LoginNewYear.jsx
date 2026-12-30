import { motion } from 'framer-motion';
import NewYearScene from '../../components/NewYearScene';
import { AuthThemeToggle, LoginFormCard } from './LoginForm';

/**
 * Variante « newyear » de la page de connexion.
 * Décor de Nouvel An (ciel étoilé, feux d'artifice, skyline) à gauche, carte
 * de connexion standard à droite.
 */
export default function LoginNewYear() {
  return (
    <main className="relative flex min-h-screen flex-col overflow-hidden bg-surface antialiased lg:block lg:bg-[#04070f]">
      {/* Décor : bandeau en haut sur mobile, moitié gauche en desktop */}
      <div className="relative h-[40vh] min-h-[240px] shrink-0 lg:absolute lg:inset-y-0 lg:left-0 lg:right-1/2 lg:h-auto lg:min-h-0">
        <NewYearScene className="h-full w-full" title />
        {/* Fondu vers la surface : la carte ne chevauche jamais la scène sur mobile */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-b from-transparent to-surface lg:hidden"
        />
      </div>

      <AuthThemeToggle />

      {/* Panneau de connexion */}
      <div className="relative z-10 flex flex-1 items-center justify-center bg-surface px-5 py-10 lg:ml-auto lg:min-h-screen lg:w-1/2 lg:flex-none lg:border-l lg:border-white/5 lg:px-10 lg:py-14">
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1] }}
          className="w-full max-w-[420px]"
        >
          <LoginFormCard
            title="Bonne année"
            subtitle="Connectez-vous pour retrouver vos tickets et votre assistant IA"
            footer={
              <p className="text-[11px] font-medium text-on-surface-variant">
                Toute l'équipe IT vous souhaite une année lumineuse et sereine.
              </p>
            }
          />

          <p className="mt-6 text-center text-[11px] text-on-surface-variant/80">
            © {new Date().getFullYear()} ERP ITSM — AI Hub Platform
          </p>
        </motion.div>
      </div>
    </main>
  );
}

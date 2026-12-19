import { useState } from 'react';
import { motion } from 'framer-motion';
import Toggle from '../Toggle';
import {
  EMAIL_RE,
  TIMEZONES,
  WEEKDAYS,
  RECURRENCE_OPTIONS,
  DYNAMIC_PERIOD_OPTIONS,
  DYNAMIC_PERIOD_VALUES,
  applyDateMode,
  describeTaskFilters,
  formatDateTime,
} from './helpers';

const inputCls =
  'w-full px-3.5 py-2.5 rounded-xl bg-surface border border-border/60 text-sm text-foreground outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 transition-all placeholder:text-muted-foreground/50';

function Field({ label, hint, children, className = '' }) {
  return (
    <div className={`space-y-1.5 ${className}`}>
      <span className="block text-xs font-semibold text-foreground">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-muted-foreground leading-relaxed">{hint}</span>}
    </div>
  );
}

function EmailTagInput({ value, onChange, placeholder, disabled }) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');

  function commit(raw) {
    const parts = String(raw || '')
      .split(/[\s,;]+/)
      .map((v) => v.trim().toLowerCase())
      .filter(Boolean);
    if (parts.length === 0) return;
    const invalid = parts.filter((addr) => !EMAIL_RE.test(addr));
    if (invalid.length > 0) {
      setError(`Adresse invalide : ${invalid.join(', ')}`);
      return;
    }
    setError('');
    onChange([...new Set([...(value || []), ...parts])]);
    setDraft('');
  }

  return (
    <div className="space-y-1">
      <div
        className={`flex flex-wrap items-center gap-1.5 min-h-[44px] px-3 py-2 rounded-xl bg-surface border border-border/60 focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20 transition-all ${
          disabled ? 'opacity-60' : ''
        }`}
      >
        {(value || []).map((email) => (
          <span
            key={email}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20 text-xs font-semibold"
          >
            {email}
            {!disabled && (
              <button
                type="button"
                aria-label={`Retirer ${email}`}
                onClick={() => onChange(value.filter((e) => e !== email))}
                className="hover:text-primary/70 cursor-pointer"
              >
                <span className="material-symbols-outlined text-[13px] leading-none">close</span>
              </button>
            )}
          </span>
        ))}
        <input
          type="text"
          value={draft}
          disabled={disabled}
          placeholder={(value || []).length === 0 ? placeholder : 'Ajouter…'}
          onChange={(e) => { setDraft(e.target.value); if (error) setError(''); }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ',' || e.key === ';') {
              e.preventDefault();
              commit(draft);
            } else if (e.key === 'Backspace' && !draft && (value || []).length > 0) {
              onChange(value.slice(0, -1));
            }
          }}
          onBlur={() => { if (draft.trim()) commit(draft); }}
          className="flex-1 min-w-[160px] bg-transparent outline-none text-sm text-foreground placeholder:text-muted-foreground/50"
        />
      </div>
      {error && <p className="text-[11px] text-red-500">{error}</p>}
    </div>
  );
}

export default function ExportScheduleTab({
  form,
  setForm,
  preview = [],
  baseConfig = {},
  editingTask = null,
  onCancelEdit,
  onOpenTasks,
  taskCount = 0,
  onDateModeChange,
}) {
  function update(patch) {
    setForm((prev) => ({ ...prev, ...patch }));
  }

  const filterConfig = applyDateMode(baseConfig, form.dateMode);
  const filterChips = describeTaskFilters(filterConfig);
  const hasViewDates = Boolean(baseConfig.dateFrom || baseConfig.dateTo);
  const isDynamicPeriod = DYNAMIC_PERIOD_VALUES.includes(form.dateMode);
  const isAllScope = baseConfig.scope === 'all';
  const viewRange = hasViewDates
    ? [baseConfig.dateFrom && `du ${baseConfig.dateFrom}`, baseConfig.dateTo && `au ${baseConfig.dateTo}`]
      .filter(Boolean).join(' ')
    : '';
  const periodHint = isAllScope
    ? "Le périmètre « Tous les tickets » ignore les filtres et la période."
    : form.dateMode === 'view' && hasViewDates
      ? `Fenêtre fixe enregistrée depuis la vue (${viewRange}) : les mêmes dates seront utilisées à chaque envoi.`
      : isDynamicPeriod
        ? "Période dynamique : les dates sont recalculées au moment de chaque exécution (ex. « 7 derniers jours » = les 7 jours précédant chaque envoi)."
        : "Aucune limite de date : chaque envoi reprend tous les tickets correspondant aux autres filtres à ce moment-là.";

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className="grid grid-cols-1 lg:grid-cols-12 gap-6"
    >
      {/* ── Colonne gauche : extraction ─────────────────────────────────── */}
      <div className="lg:col-span-5 space-y-4">
        <section className="rounded-2xl border border-border/50 bg-surface-container-low/50 p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-primary/10 flex items-center justify-center text-primary">
                <span className="material-symbols-outlined text-[19px]">mail</span>
              </div>
              <div>
                <h3 className="text-sm font-bold text-foreground">Extraction à envoyer</h3>
                <p className="text-[11px] text-muted-foreground">
                  {editingTask
                    ? 'Filtres enregistrés dans la tâche'
                    : 'Filtres de la vue actuelle et options d\'export'}
                </p>
              </div>
            </div>
            {editingTask && (
              <button
                type="button"
                onClick={onCancelEdit}
                className="text-[11px] font-semibold text-primary hover:text-primary/80 cursor-pointer"
              >
                Nouvelle tâche
              </button>
            )}
          </div>

          <div className="flex flex-wrap gap-1.5">
            {filterChips.length === 0 ? (
              <span className="px-2 py-1 rounded-lg bg-surface border border-border/40 text-[11px] text-muted-foreground">
                Tous les tickets visibles
              </span>
            ) : (
              filterChips.map((chip) => (
                <span
                  key={chip}
                  className="px-2 py-1 rounded-lg bg-surface border border-border/40 text-[11px] font-medium text-muted-foreground"
                >
                  {chip}
                </span>
              ))
            )}
          </div>

          <Field
            label="Période des tickets"
            hint={periodHint}
          >
            <select
              value={form.dateMode || 'none'}
              onChange={(e) => {
                update({ dateMode: e.target.value });
                if (onDateModeChange) onDateModeChange(e.target.value);
              }}
              disabled={isAllScope}
              className={`${inputCls} ${isAllScope ? 'opacity-60 cursor-not-allowed' : ''}`}
            >
              <option value="view">
                {hasViewDates ? `Comme la vue (${viewRange})` : 'Comme la vue (toutes les dates)'}
              </option>
              <option value="none">Toutes les dates (aucune limite)</option>
              <optgroup label="Périodes dynamiques (recalculées à chaque envoi)">
                {DYNAMIC_PERIOD_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </optgroup>
            </select>
          </Field>

          {isDynamicPeriod && !isAllScope && (
            <div className="flex items-start gap-2 px-3 py-2.5 rounded-xl border border-primary/25 bg-primary/5">
              <span className="material-symbols-outlined text-[16px] text-primary shrink-0 mt-0.5">autorenew</span>
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                <strong className="text-foreground">Dates calculées à l'exécution :</strong> à chaque envoi,
                la période est recalculée par rapport au jour de l'exécution. Une planification mensuelle
                enverra donc les tickets de la période choisie au moment de l'envoi, et non les mêmes tickets à chaque fois.
              </p>
            </div>
          )}

          <Field label="Nom de la tâche">
            <input
              type="text"
              value={form.name}
              onChange={(e) => update({ name: e.target.value })}
              placeholder="Ex. Récap hebdo des tickets ouverts"
              maxLength={200}
              className={inputCls}
            />
          </Field>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Destinataires *" hint="Ils recevront l'email avec le fichier en pièce jointe.">
              <EmailTagInput
                value={form.recipients}
                onChange={(v) => update({ recipients: v })}
                placeholder="prenom.nom@entreprise.ci"
              />
            </Field>
            <Field label="Copie (CC)" hint="Optionnel. Les destinataires sont exclus du CC.">
              <EmailTagInput
                value={form.cc}
                onChange={(v) => update({ cc: v })}
                placeholder="adresses en copie…"
              />
            </Field>
          </div>

          <Field label="Format du fichier" hint="Les envois par email sont disponibles en Excel ou CSV.">
            <div className="grid grid-cols-2 gap-2">
              {[
                { value: 'xlsx', label: 'Excel', ext: '.xlsx', icon: 'table_view' },
                { value: 'csv', label: 'CSV', ext: '.csv', icon: 'description' },
              ].map((opt) => {
                const active = form.format === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => update({ format: opt.value })}
                    className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl border-2 text-left transition-all cursor-pointer ${
                      active
                        ? 'border-primary/50 bg-primary/5 ring-1 ring-primary/20'
                        : 'border-border/50 bg-surface hover:border-border'
                    }`}
                  >
                    <span className={`material-symbols-outlined text-[18px] ${active ? 'text-primary' : 'text-muted-foreground'}`}>
                      {opt.icon}
                    </span>
                    <span className="min-w-0">
                      <span className={`block text-xs font-bold ${active ? 'text-foreground' : 'text-muted-foreground'}`}>{opt.label}</span>
                      <span className="block text-[10px] text-muted-foreground/70">{opt.ext}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </Field>

          <div className="grid grid-cols-1 gap-4">
            <Field label="Objet de l'email" hint="Variables disponibles : {count}, {date}, {filters}">
              <input
                type="text"
                value={form.subject}
                onChange={(e) => update({ subject: e.target.value })}
                placeholder="Rapport de tickets — {count} ticket(s) — {date}"
                maxLength={200}
                className={inputCls}
              />
            </Field>
            <Field label="Message d'accompagnement">
              <textarea
                value={form.message}
                onChange={(e) => update({ message: e.target.value })}
                rows={3}
                placeholder="Bonjour, voici l'extraction des tickets demandée."
                maxLength={2000}
                className={`${inputCls} resize-none`}
              />
            </Field>
          </div>
        </section>

        {taskCount > 0 && (
          <button
            type="button"
            onClick={onOpenTasks}
            className="w-full flex items-center justify-between gap-2 px-4 py-3 rounded-xl border border-border/50 bg-surface hover:border-primary/40 hover:bg-primary/5 transition-all cursor-pointer group"
          >
            <span className="flex items-center gap-2 text-xs font-semibold text-foreground">
              <span className="material-symbols-outlined text-[18px] text-primary">pending_actions</span>
              Voir les tâches planifiées
            </span>
            <span className="px-2 py-0.5 rounded-full bg-primary/10 text-primary text-[11px] font-bold">
              {taskCount}
            </span>
          </button>
        )}
      </div>

      {/* ── Colonne droite : planification ──────────────────────────────── */}
      <div className="lg:col-span-7 space-y-4">
        <section className="rounded-2xl border border-border/50 bg-surface-container-low/50 p-5 space-y-5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-primary/10 flex items-center justify-center text-primary">
                <span className="material-symbols-outlined text-[19px]">event_repeat</span>
              </div>
              <div>
                <h3 className="text-sm font-bold text-foreground">Planification de l'envoi</h3>
                <p className="text-[11px] text-muted-foreground">
                  Le fichier est généré au moment de chaque exécution.
                </p>
              </div>
            </div>
            <label className="flex items-center gap-2 px-3 py-1.5 rounded-xl border border-border/50 bg-surface">
              <Toggle
                checked={form.isActive}
                onChange={(v) => update({ isActive: v })}
                label="Tâche active"
              />
              <span className="text-xs font-semibold text-muted-foreground">
                {form.isActive ? 'Active' : 'En pause'}
              </span>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => update({ scheduleType: 'RECURRING' })}
              className={`flex items-center gap-3 p-3.5 rounded-xl border-2 text-left transition-all cursor-pointer ${
                form.scheduleType === 'RECURRING'
                  ? 'border-primary/50 bg-primary/5 ring-1 ring-primary/20'
                  : 'border-border/50 bg-surface hover:border-border'
              }`}
            >
              <span className={`material-symbols-outlined text-2xl ${form.scheduleType === 'RECURRING' ? 'text-primary' : 'text-muted-foreground'}`}>
                event_repeat
              </span>
              <span>
                <span className="block text-xs font-bold text-foreground">Récurrente</span>
                <span className="block text-[11px] text-muted-foreground">Intervalle, jour, semaine ou mois</span>
              </span>
            </button>
            <button
              type="button"
              onClick={() => update({ scheduleType: 'ONCE' })}
              className={`flex items-center gap-3 p-3.5 rounded-xl border-2 text-left transition-all cursor-pointer ${
                form.scheduleType === 'ONCE'
                  ? 'border-primary/50 bg-primary/5 ring-1 ring-primary/20'
                  : 'border-border/50 bg-surface hover:border-border'
              }`}
            >
              <span className={`material-symbols-outlined text-2xl ${form.scheduleType === 'ONCE' ? 'text-primary' : 'text-muted-foreground'}`}>
                event
              </span>
              <span>
                <span className="block text-xs font-bold text-foreground">Ponctuelle</span>
                <span className="block text-[11px] text-muted-foreground">Une seule fois à une date précise</span>
              </span>
            </button>
          </div>

          {form.scheduleType === 'ONCE' ? (
            <Field
              label="Date et heure d'exécution"
              hint="Heure locale de votre navigateur. La tâche se met en pause automatiquement après l'envoi."
            >
              <input
                type="datetime-local"
                value={form.runAt}
                onChange={(e) => update({ runAt: e.target.value })}
                className={inputCls}
              />
            </Field>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field label="Récurrence">
                  <select
                    value={form.recurrence}
                    onChange={(e) => update({ recurrence: e.target.value })}
                    className={inputCls}
                  >
                    {RECURRENCE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </Field>

                {form.recurrence === 'INTERVAL' && (
                  <Field label="Intervalle (minutes)" hint="Minimum 1 minute.">
                    <input
                      type="number"
                      min={1}
                      max={525600}
                      value={form.intervalMinutes}
                      onChange={(e) => update({ intervalMinutes: Math.max(1, Number(e.target.value) || 1) })}
                      className={inputCls}
                    />
                  </Field>
                )}

                {form.recurrence !== 'INTERVAL' && (
                  <Field label="Heure d'envoi">
                    <input
                      type="time"
                      value={form.timeOfDay}
                      onChange={(e) => update({ timeOfDay: e.target.value })}
                      className={inputCls}
                    />
                  </Field>
                )}

                {form.recurrence === 'WEEKLY' && (
                  <Field label="Jour de la semaine">
                    <select
                      value={form.dayOfWeek}
                      onChange={(e) => update({ dayOfWeek: Number(e.target.value) })}
                      className={inputCls}
                    >
                      {WEEKDAYS.map((d) => (
                        <option key={d.value} value={d.value}>{d.label}</option>
                      ))}
                    </select>
                  </Field>
                )}

                {form.recurrence === 'MONTHLY' && (
                  <Field label="Jour du mois" hint="Borné au dernier jour si le mois est plus court.">
                    <input
                      type="number"
                      min={1}
                      max={31}
                      value={form.dayOfMonth}
                      onChange={(e) => update({ dayOfMonth: Math.max(1, Math.min(31, Number(e.target.value) || 1)) })}
                      className={inputCls}
                    />
                  </Field>
                )}

                <Field label="Fuseau horaire">
                  <select
                    value={form.timezone}
                    onChange={(e) => update({ timezone: e.target.value })}
                    className={inputCls}
                  >
                    {[...new Set([form.timezone, ...TIMEZONES])].filter(Boolean).map((tz) => (
                      <option key={tz} value={tz}>{tz}</option>
                    ))}
                  </select>
                </Field>
              </div>

              {preview.length > 0 && (
                <div className="rounded-xl border border-primary/25 bg-primary/5 p-3.5">
                  <p className="text-[10px] font-bold text-primary uppercase tracking-wider mb-2">
                    Prochaines exécutions
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {preview.slice(0, 4).map((iso) => (
                      <span
                        key={iso}
                        className="px-2.5 py-1 rounded-lg bg-surface border border-border/40 text-[11px] font-semibold text-foreground"
                      >
                        {formatDateTime(iso, form.timezone)}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </section>

        <div className="flex items-start gap-2.5 px-4 py-3 rounded-xl border border-border/40 bg-surface-container-low/30">
          <span className="material-symbols-outlined text-[17px] text-primary/80 shrink-0 mt-0.5">info</span>
          <p className="text-[11px] text-muted-foreground leading-relaxed">
            L'email part depuis le compte d'envoi actif avec le fichier en pièce jointe.
            Les filtres et colonnes choisis dans la vue sont enregistrés avec la tâche, qui continue
            de fonctionner même si la vue change. Vous pouvez tester un envoi immédiat depuis l'onglet
            <strong className="text-foreground"> Tâches planifiées</strong>.
          </p>
        </div>
      </div>
    </motion.div>
  );
}

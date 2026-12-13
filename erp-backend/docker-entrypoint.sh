#!/bin/sh
set -e

echo "Attente de PostgreSQL..."

# DATABASE_URL contient des paramètres Prisma (?schema=public) que psql ne comprend pas.
# On extrait uniquement la partie URL de base (avant le premier '?').
PG_URL="${DATABASE_URL%%\?*}"

until PGCONNECT_TIMEOUT=5 psql "${PG_URL}" -c "SELECT 1" > /dev/null 2>&1; do
  sleep 2
done
echo "PostgreSQL prêt."

echo "Résolution des éventuelles migrations en échec..."
npx prisma migrate resolve --rolled-back 20260727000000_add_missing_columns 2>/dev/null || true
npx prisma migrate resolve --rolled-back 20260727000100_add_remaining_missing_columns 2>/dev/null || true
npx prisma migrate resolve --rolled-back 20260820110000_enforce_single_permission_group_per_user 2>/dev/null || true
npx prisma migrate resolve --rolled-back 20260908095000_add_secondary_requester_and_email_failure_recipients 2>/dev/null || true
npx prisma migrate resolve --applied 20260908102000_add_missing_columns 2>/dev/null || true

# Migration login theme : appliquer directement via SQL si la colonne est absente
# (contourne le drift DB où Prisma croit la migration déjà appliquée)
COLONNE=$(PGCONNECT_TIMEOUT=5 psql "${PG_URL}" -t -A -c "SELECT 1 FROM information_schema.columns WHERE table_name='SystemSettings' AND column_name='loginThemeMode'" 2>/dev/null || true)
if [ "$COLONNE" != "1" ]; then
  echo "Colonne loginThemeMode absente — application directe du SQL..."
  set +e
  PGCONNECT_TIMEOUT=5 psql "${PG_URL}" -c "ALTER TABLE \"SystemSettings\" ADD COLUMN IF NOT EXISTS \"loginThemeMode\" TEXT NOT NULL DEFAULT 'daily_rotation';"
  PGCONNECT_TIMEOUT=5 psql "${PG_URL}" -c "ALTER TABLE \"SystemSettings\" ADD COLUMN IF NOT EXISTS \"loginThemeFixedVariant\" TEXT NOT NULL DEFAULT 'classic';"
  PGCONNECT_TIMEOUT=5 psql "${PG_URL}" -c "ALTER TABLE \"SystemSettings\" ADD COLUMN IF NOT EXISTS \"loginThemeEnabledVariants\" TEXT[] NOT NULL DEFAULT ARRAY['classic','split','hero','minimal']::TEXT[];"
  set -e
  # Vérification
  COLONNE_APRES=$(PGCONNECT_TIMEOUT=5 psql "${PG_URL}" -t -A -c "SELECT 1 FROM information_schema.columns WHERE table_name='SystemSettings' AND column_name='loginThemeMode'" 2>/dev/null || true)
  if [ "$COLONNE_APRES" = "1" ]; then
    echo "Colonnes loginTheme ajoutées avec succès."
  else
    echo "ERREUR: les colonnes loginTheme n'ont pas pu être ajoutées!"
  fi
else
  echo "Colonne loginThemeMode déjà présente — rien à faire."
fi

# Colonnes observerSummary (récapitulatif hebdomadaaire observateurs)
# (contourne le drift DB — migration 20260912000000 parfois absente de l'image déployée)
COL_OBS=$(PGCONNECT_TIMEOUT=5 psql "${PG_URL}" -t -A -c "SELECT 1 FROM information_schema.columns WHERE table_name='SystemSettings' AND column_name='observerSummaryEnabled'" 2>/dev/null || true)
if [ "$COL_OBS" != "1" ]; then
  echo "Colonnes observerSummary absentes — application directe du SQL..."
  set +e
  PGCONNECT_TIMEOUT=5 psql "${PG_URL}" -c "ALTER TABLE \"SystemSettings\" ADD COLUMN IF NOT EXISTS \"observerSummaryEnabled\" BOOLEAN NOT NULL DEFAULT false;"
  PGCONNECT_TIMEOUT=5 psql "${PG_URL}" -c "ALTER TABLE \"SystemSettings\" ADD COLUMN IF NOT EXISTS \"observerSummaryDay\" INTEGER NOT NULL DEFAULT 1;"
  PGCONNECT_TIMEOUT=5 psql "${PG_URL}" -c "ALTER TABLE \"SystemSettings\" ADD COLUMN IF NOT EXISTS \"observerSummaryTime\" TEXT NOT NULL DEFAULT '09:00';"
  PGCONNECT_TIMEOUT=5 psql "${PG_URL}" -c "ALTER TABLE \"SystemSettings\" ADD COLUMN IF NOT EXISTS \"observerSummaryLastSentDate\" TEXT;"
  set -e
  echo "Colonnes observerSummary ajoutées avec succès."
else
  echo "Colonne observerSummaryEnabled déjà présente — rien à faire."
fi

# Colonnes secondaryRequester / location / emailFailureNotificationRecipients
# (contourne le drift DB — ces colonnes peuvent manquer si les migrations n'ont pas été appliquées)
COL_SR=$(PGCONNECT_TIMEOUT=5 psql "${PG_URL}" -t -A -c "SELECT 1 FROM information_schema.columns WHERE table_name='Ticket' AND column_name='secondaryRequesterId'" 2>/dev/null || true)
COL_LOC=$(PGCONNECT_TIMEOUT=5 psql "${PG_URL}" -t -A -c "SELECT 1 FROM information_schema.columns WHERE table_name='Ticket' AND column_name='locationId'" 2>/dev/null || true)
COL_EFR=$(PGCONNECT_TIMEOUT=5 psql "${PG_URL}" -t -A -c "SELECT 1 FROM information_schema.columns WHERE table_name='SystemSettings' AND column_name='emailFailureNotificationRecipients'" 2>/dev/null || true)
if [ "$COL_SR" != "1" ] || [ "$COL_LOC" != "1" ] || [ "$COL_EFR" != "1" ]; then
  echo "Colonnes Ticket/SystemSettings manquantes — application directe du SQL..."
  set +e
  [ "$COL_LOC" != "1" ] && PGCONNECT_TIMEOUT=5 psql "${PG_URL}" -c "ALTER TABLE \"Ticket\" ADD COLUMN IF NOT EXISTS \"locationId\" INTEGER;"
  [ "$COL_LOC" != "1" ] && PGCONNECT_TIMEOUT=5 psql "${PG_URL}" -c "ALTER TABLE \"Ticket\" ADD COLUMN IF NOT EXISTS \"locationName\" TEXT;"
  [ "$COL_SR" != "1" ] && PGCONNECT_TIMEOUT=5 psql "${PG_URL}" -c "ALTER TABLE \"Ticket\" ADD COLUMN IF NOT EXISTS \"secondaryRequesterId\" INTEGER;"
  [ "$COL_SR" != "1" ] && PGCONNECT_TIMEOUT=5 psql "${PG_URL}" -c "CREATE INDEX IF NOT EXISTS \"Ticket_secondaryRequesterId_idx\" ON \"Ticket\"(\"secondaryRequesterId\");"
  [ "$COL_SR" != "1" ] && PGCONNECT_TIMEOUT=5 psql "${PG_URL}" -c "DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Ticket_secondaryRequesterId_fkey') THEN ALTER TABLE \"Ticket\" ADD CONSTRAINT \"Ticket_secondaryRequesterId_fkey\" FOREIGN KEY (\"secondaryRequesterId\") REFERENCES \"User\"(\"id\") ON DELETE SET NULL ON UPDATE CASCADE; END IF; END \$\$;"
  [ "$COL_EFR" != "1" ] && PGCONNECT_TIMEOUT=5 psql "${PG_URL}" -c "ALTER TABLE \"SystemSettings\" ADD COLUMN IF NOT EXISTS \"emailFailureNotificationRecipients\" TEXT[] DEFAULT ARRAY[]::TEXT[];"
  set -e
  echo "Colonnes Ticket/SystemSettings ajoutées avec succès."
fi

# Colonne requesterIds (tableau de demandeurs)
COL_RIDS=$(PGCONNECT_TIMEOUT=5 psql "${PG_URL}" -t -A -c "SELECT 1 FROM information_schema.columns WHERE table_name='Ticket' AND column_name='requesterIds'" 2>/dev/null || true)
if [ "$COL_RIDS" != "1" ]; then
  echo "Colonne Ticket.requesterIds manquante — application directe du SQL..."
  set +e
  PGCONNECT_TIMEOUT=5 psql "${PG_URL}" -c "ALTER TABLE \"Ticket\" ADD COLUMN IF NOT EXISTS \"requesterIds\" INTEGER[] DEFAULT ARRAY[]::INTEGER[];"
  # Backfill depuis requesterId + secondaryRequesterId
  PGCONNECT_TIMEOUT=5 psql "${PG_URL}" -c "UPDATE \"Ticket\" SET \"requesterIds\" = (CASE WHEN \"requesterId\" IS NOT NULL AND \"secondaryRequesterId\" IS NOT NULL THEN ARRAY[\"requesterId\", \"secondaryRequesterId\"] WHEN \"requesterId\" IS NOT NULL THEN ARRAY[\"requesterId\"] ELSE ARRAY[]::INTEGER[] END) WHERE \"requesterId\" IS NOT NULL OR \"secondaryRequesterId\" IS NOT NULL;"
  set -e
  echo "Colonne Ticket.requesterIds ajoutée avec succès."
fi

# La colonne est garantie ci-dessus : normaliser en NOT NULL (aligné avec la migration)
# puis marquer la migration 20260908120000 comme APPLIQUÉE dans _prisma_migrations.
# Sans ça, son statut FAILED déclenche P3009 et prisma migrate deploy refuse TOUTE
# nouvelle migration à chaque déploiement (erreur avalée par le '|| echo' ci-dessous).
set +e
PGCONNECT_TIMEOUT=5 psql "${PG_URL}" -c "UPDATE \"Ticket\" SET \"requesterIds\" = ARRAY[]::INTEGER[] WHERE \"requesterIds\" IS NULL;" 2>/dev/null || true
PGCONNECT_TIMEOUT=5 psql "${PG_URL}" -c "ALTER TABLE \"Ticket\" ALTER COLUMN \"requesterIds\" SET NOT NULL;" 2>/dev/null || true
npx prisma migrate resolve --applied 20260908120000_add_requester_ids_array 2>/dev/null || true
set -e

echo "Migration de la base de données..."
# Pré-vol RAG : la migration 20261213090000 réécrit les tables de chunks (colonne
# GÉNÉRÉE `searchVector`). Coût mesuré : ~110 s pour 100 000 chunks de mail, pendant
# lesquelles les écritures/lectures de ces tables sont bloquées. On annonce le volume
# pour que la lenteur du démarrage soit explicable dans les logs.
COL_RAG=$(PGCONNECT_TIMEOUT=5 psql "${PG_URL}" -t -A -c "SELECT count(*) FROM information_schema.columns WHERE column_name IN ('contextHeader','searchVector') AND table_name IN ('KnowledgeChunk','EmailRagChunk')" 2>/dev/null || echo 0)
if [ "$COL_RAG" != "4" ]; then
  EST=$(PGCONNECT_TIMEOUT=5 psql "${PG_URL}" -t -A -c "SELECT relname || ': ' || GREATEST(reltuples,0)::bigint || ' lignes' FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND relname IN ('EmailRagChunk','KnowledgeChunk')" 2>/dev/null | tr '\n' ' ')
  echo "Colonnes RAG absentes — réécriture des tables de chunks (${EST})…"
fi

npx prisma migrate deploy || echo "⚠️  migrate deploy a échoué (DB drift ou migration manquante), on continue avec le schéma existant"

# Garde-fou : `migrate deploy` ci-dessus tolère l'échec, mais le code applicatif, lui,
# ÉCRIT `contextHeader` et LIT `searchVector`. Sans ces colonnes, la recherche RAG
# (chatbot, vocal, base de connaissances) échoue en SQL et l'indexation des mails
# journalise des erreurs. On ne refuse PAS de démarrer pour autant : sur un déploiement
# mono-conteneur sans healthcheck (Dokploy), `restart: always` transformerait un RAG
# dégradé en plateforme totalement indisponible — alors que les tickets, eux, continuent
# de fonctionner (l'indexation RAG est fire-and-forget). On crie donc très fort.
COL_RAG=$(PGCONNECT_TIMEOUT=5 psql "${PG_URL}" -t -A -c "SELECT count(*) FROM information_schema.columns WHERE column_name IN ('contextHeader','searchVector') AND table_name IN ('KnowledgeChunk','EmailRagChunk')" 2>/dev/null || echo 0)
if [ "$COL_RAG" != "4" ]; then
  echo "############################################################"
  echo "#  ATTENTION : COLONNES RAG MANQUANTES ($COL_RAG/4)          #"
  echo "#  Migration 20261213090000_contextual_chunk_headers      #"
  echo "#  NON appliquée : la recherche RAG est HORS SERVICE.      #"
  echo "#  Tickets et mails continuent de fonctionner.            #"
  echo "#  Correctif : npx prisma migrate deploy                  #"
  echo "#  (si une tentative précédente a échoué :                #"
  echo "#   npx prisma migrate resolve --rolled-back \\            #"
  echo "#     20261213090000_contextual_chunk_headers)            #"
  echo "############################################################"
fi

echo "Génération du client Prisma..."
npx prisma generate 2>&1 || echo "⚠️  prisma generate a échoué, on utilise le client pré-généré"

echo "Seed initial..."
node prisma/seed.js 2>/dev/null || true

echo "Démarrage du serveur..."

# Générer un certificat auto-signé si TLS_CERT_PATH n'existe pas encore
if [ -n "$TLS_CERT_PATH" ] && [ ! -f "$TLS_CERT_PATH" ]; then
  echo "Génération du certificat auto-signé..."
  mkdir -p "$(dirname "$TLS_CERT_PATH")"
  # IPs à inclure dans le SAN : localhost + container + hôte LAN (pour micro sur https://10.x)
  CONTAINER_IP=$(hostname -I 2>/dev/null | awk '{print $1}' || echo "127.0.0.1")
  # IP de l'hôte vue depuis le container (host.docker.internal → 10.0.70.126 en LAN)
  HOST_IP=""
  if getent hosts host.docker.internal >/dev/null 2>&1; then
    HOST_IP=$(getent hosts host.docker.internal 2>/dev/null | awk '{print $1}' | head -1)
  fi
  # Variable d'env optionnelle pour forcer des SAN supplémentaires (ex: TLS_SAN_IPS="10.0.70.126,10.0.70.127")
  EXTRA_IPS="${TLS_SAN_IPS:-}"
  if [ -n "$FRONTEND_URL" ]; then
    FRONTEND_HOST=$(echo "$FRONTEND_URL" | sed -E 's|https?://||' | cut -d: -f1 | cut -d/ -f1)
    case "$FRONTEND_HOST" in
      *.*.*.*) # ressemble à une IP
        if [ "$FRONTEND_HOST" != "$CONTAINER_IP" ] && [ "$FRONTEND_HOST" != "$HOST_IP" ] && [ "$FRONTEND_HOST" != "127.0.0.1" ] && [ "$FRONTEND_HOST" != "localhost" ]; then
          EXTRA_IPS="${EXTRA_IPS:+$EXTRA_IPS,}$FRONTEND_HOST"
        fi
        ;;
    esac
  fi
  SAN="DNS:localhost,IP:127.0.0.1,IP:${CONTAINER_IP}"
  if [ -n "$HOST_IP" ] && [ "$HOST_IP" != "$CONTAINER_IP" ] && [ "$HOST_IP" != "127.0.0.1" ]; then
    SAN="${SAN},IP:${HOST_IP}"
  fi
  if [ -n "$EXTRA_IPS" ]; then
    for ip in $(echo "$EXTRA_IPS" | tr ',' ' '); do
      ip=$(echo "$ip" | xargs)
      if [ -n "$ip" ] && ! echo "$SAN" | grep -q "IP:${ip}"; then
        SAN="${SAN},IP:${ip}"
      fi
    done
  fi
  echo "SAN: $SAN"
  openssl req -x509 -nodes -days 3650 -newkey rsa:2048 \
    -keyout "$TLS_KEY_PATH" \
    -out "$TLS_CERT_PATH" \
    -subj "/C=CI/ST=Abidjan/O=Prosuma/CN=${CONTAINER_IP}" \
    -addext "subjectAltName=${SAN}" \
    2>/dev/null && echo "Certificat auto-signé généré (SAN: $SAN)" || echo "⚠️  Échec génération certificat"
fi

exec node src/server.js

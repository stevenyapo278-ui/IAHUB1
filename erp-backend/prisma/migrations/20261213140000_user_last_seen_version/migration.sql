-- Journal des nouveautés : mémorise la dernière version vue par chaque utilisateur.
-- null = l'utilisateur n'a jamais été informé (il recevra la dernière release à sa
-- prochaine connexion). L'accusé de lecture est écrit par POST /api/releases/seen.
ALTER TABLE "User" ADD COLUMN "lastSeenVersion" TEXT;
ALTER TABLE "User" ADD COLUMN "lastSeenVersionAt" TIMESTAMP(3);

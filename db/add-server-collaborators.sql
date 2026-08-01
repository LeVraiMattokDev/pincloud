-- Migration : collaboration sur un serveur
--
-- Le propriétaire d'un serveur peut en partager l'exploitation (console,
-- actions power, fichiers, sauvegardes) avec d'autres comptes PinCloud.
-- La facturation, le renouvellement, le changement d'egg, la suppression et la
-- gestion des collaborateurs restent réservés au propriétaire (servers.user_id).
--
-- Additive et idempotente : rejouée à chaque démarrage (lib/migrate.js).
-- Rejouable à la main : node db/run-sql.js db/add-server-collaborators.sql

-- Verrou : deux instances qui démarrent en même temps (déploiement progressif)
-- ne peuvent pas jouer la migration en parallèle.
SELECT pg_advisory_xact_lock(874102);

CREATE TABLE IF NOT EXISTS server_collaborators (
    id SERIAL PRIMARY KEY,
    server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    -- Un même compte ne peut être invité qu'une fois sur un serveur donné :
    -- la contrainte évite les doublons sans passer par un SELECT préalable.
    UNIQUE (server_id, user_id)
);

-- Listage des serveurs partagés avec un utilisateur (tableau de bord).
CREATE INDEX IF NOT EXISTS idx_server_collaborators_user ON server_collaborators(user_id);

-- Listage des collaborateurs d'un serveur (page de gestion) et cascade de
-- suppression quand le serveur disparaît.
CREATE INDEX IF NOT EXISTS idx_server_collaborators_server ON server_collaborators(server_id);

-- --- Rattrapage des clés étrangères ------------------------------------------
--
-- Le CREATE TABLE ci-dessus est un NO-OP sur une base où la table existe déjà.
-- Une version antérieure de ce fichier déclarait server_id et user_id sans
-- REFERENCES : ces bases-là n'ont jamais reçu les clés étrangères, et ne les
-- recevront jamais tant qu'on se contente d'un CREATE TABLE IF NOT EXISTS. La
-- migration décrivait donc un schéma vers lequel elle ne convergeait pas.
--
-- Conséquence concrète : supprimer un serveur ou un compte laissait derrière
-- lui des lignes collaborateurs orphelines. Elles accordent un accès à un
-- serveur qui n'existe plus et faussent les jointures dès qu'un identifiant est
-- réattribué par la séquence.
--
-- ALTER TABLE ... ADD CONSTRAINT ... FOREIGN KEY refuse de s'exécuter tant qu'il
-- reste un orphelin : le ménage doit être fait ici, dans la même transaction.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'server_collaborators_server_id_fkey'
          AND conrelid = 'server_collaborators'::regclass
    ) THEN
        -- Le verrou ferme la fenêtre entre le nettoyage et la pose de la
        -- contrainte : sans lui, une insertion concurrente pourrait glisser un
        -- nouvel orphelin et faire échouer l'ALTER TABLE. Il est relâché à la
        -- fin de la transaction, quelques millisecondes plus tard.
        LOCK TABLE server_collaborators IN EXCLUSIVE MODE;

        -- Ciblé : seules les lignes dont le serveur a réellement disparu sont
        -- supprimées. Une ligne valide n'est jamais touchée.
        DELETE FROM server_collaborators sc
        WHERE NOT EXISTS (SELECT 1 FROM servers s WHERE s.id = sc.server_id);

        ALTER TABLE server_collaborators
            ADD CONSTRAINT server_collaborators_server_id_fkey
            FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE CASCADE;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'server_collaborators_user_id_fkey'
          AND conrelid = 'server_collaborators'::regclass
    ) THEN
        LOCK TABLE server_collaborators IN EXCLUSIVE MODE;

        DELETE FROM server_collaborators sc
        WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = sc.user_id);

        ALTER TABLE server_collaborators
            ADD CONSTRAINT server_collaborators_user_id_fkey
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
    END IF;

    -- Même raisonnement pour l'unicité : une base créée avant l'ajout de la
    -- contrainte UNIQUE peut porter des doublons, qui feraient échouer l'ALTER.
    -- On garde la plus ancienne invitation (id minimal), la seule que
    -- l'application aurait dû accepter.
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'server_collaborators_server_id_user_id_key'
          AND conrelid = 'server_collaborators'::regclass
    ) THEN
        LOCK TABLE server_collaborators IN EXCLUSIVE MODE;

        DELETE FROM server_collaborators sc
        WHERE EXISTS (
            SELECT 1 FROM server_collaborators older
            WHERE older.server_id = sc.server_id
              AND older.user_id = sc.user_id
              AND older.id < sc.id
        );

        ALTER TABLE server_collaborators
            ADD CONSTRAINT server_collaborators_server_id_user_id_key
            UNIQUE (server_id, user_id);
    END IF;
END $$;

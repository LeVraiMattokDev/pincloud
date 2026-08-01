-- Journal d'activité : trace des actions conséquentes sur un serveur.
--
-- Manque relevé par l'administrateur exigeant de la campagne : rien ne dit qui
-- a redémarré, réinstallé, changé l'offre, résilié, ajouté un collaborateur…
-- Utile au propriétaire (transparence) comme au support (diagnostic).
--
-- Choix de conception :
-- - user_id ON DELETE SET NULL : si un compte est supprimé, ses actions
--   restent au journal (l'acteur devient anonyme, mais l'événement subsiste).
-- - server_id ON DELETE SET NULL : une résiliation supprime le serveur mais
--   pas son historique. Le nom du serveur est donc dupliqué dans `detail` au
--   moment de l'écriture, pour rester lisible une fois le serveur parti.
-- - Pas de contrainte de valeur sur `action` : c'est une clé applicative
--   (« server.power », « server.reinstall »…), la liste évolue avec le code.
CREATE TABLE IF NOT EXISTS activity_log (
    id SERIAL PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    server_id INTEGER REFERENCES servers(id) ON DELETE SET NULL,
    action VARCHAR(50) NOT NULL,
    detail TEXT,
    ip_address VARCHAR(64),
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_activity_server ON activity_log(server_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_user ON activity_log(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_log(created_at DESC);

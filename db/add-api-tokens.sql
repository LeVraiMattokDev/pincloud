-- Jetons d'API personnels.
--
-- Manque relevé par l'administrateur exigeant : aucun moyen de scripter son
-- parc (statut, redémarrages…) sans passer par le navigateur. Un jeton
-- s'authentifie comme son propriétaire sur /api, en en-tête Bearer.
--
-- Sécurité :
-- - On ne stocke JAMAIS le jeton en clair, seulement son SHA-256. Une fuite de
--   la base ne révèle donc aucun jeton utilisable.
-- - `token_prefix` (les premiers caractères) sert uniquement à l'affichage,
--   pour que le propriétaire reconnaisse un jeton sans qu'on ait à le stocker.
-- - `revoked_at` : révocation sans suppression, pour garder une trace.
CREATE TABLE IF NOT EXISTS api_tokens (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL,
    token_prefix VARCHAR(16) NOT NULL,
    token_hash CHAR(64) NOT NULL,
    last_used_at TIMESTAMP,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    revoked_at TIMESTAMP
);

-- Recherche par hash à chaque appel authentifié : index unique (un hash
-- identifie au plus un jeton).
CREATE UNIQUE INDEX IF NOT EXISTS idx_api_tokens_hash ON api_tokens(token_hash);
CREATE INDEX IF NOT EXISTS idx_api_tokens_user ON api_tokens(user_id, created_at DESC);

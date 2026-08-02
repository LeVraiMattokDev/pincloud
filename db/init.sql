-- PinCloud schema

DROP TABLE IF EXISTS ticket_messages CASCADE;
DROP TABLE IF EXISTS pdf_templates CASCADE;
DROP TABLE IF EXISTS tickets CASCADE;
DROP TABLE IF EXISTS settings CASCADE;
DROP TABLE IF EXISTS billing_periods CASCADE;
DROP TABLE IF EXISTS promo_codes CASCADE;
DROP TABLE IF EXISTS servers CASCADE;
DROP TABLE IF EXISTS invoices CASCADE;
DROP TABLE IF EXISTS content_blocks CASCADE;
DROP TABLE IF EXISTS offer_locations CASCADE;
DROP TABLE IF EXISTS offer_eggs CASCADE;
DROP TABLE IF EXISTS offer_options CASCADE;
DROP TABLE IF EXISTS offers CASCADE;
DROP TABLE IF EXISTS categories CASCADE;
DROP TABLE IF EXISTS locations CASCADE;
DROP TABLE IF EXISTS users CASCADE;

CREATE TABLE users (
    id SERIAL PRIMARY KEY,
    email VARCHAR(255) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    name VARCHAR(255) NOT NULL,
    role VARCHAR(20) NOT NULL DEFAULT 'client' CHECK (role IN ('client', 'admin', 'staff')),
    active BOOLEAN NOT NULL DEFAULT true,
    phone VARCHAR(50),
    address VARCHAR(255),
    city VARCHAR(100),
    postal_code VARCHAR(20),
    country VARCHAR(100),
    company VARCHAR(255),
    vat_number VARCHAR(50),
    pterodactyl_id INTEGER,
    pterodactyl_password VARCHAR(255),
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_users_email ON users(email);
CREATE INDEX idx_users_role ON users(role);

CREATE TABLE locations (
    id SERIAL PRIMARY KEY,
    code VARCHAR(20) UNIQUE NOT NULL,
    name VARCHAR(100) NOT NULL,
    description VARCHAR(255),
    flag VARCHAR(10),
    pterodactyl_location_id INTEGER,
    active BOOLEAN NOT NULL DEFAULT true,
    order_index INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_locations_active ON locations(active);
CREATE INDEX idx_locations_order ON locations(order_index);

CREATE TABLE categories (
    id SERIAL PRIMARY KEY,
    slug VARCHAR(50) UNIQUE NOT NULL,
    name VARCHAR(100) NOT NULL,
    description TEXT,
    icon VARCHAR(50),
    active BOOLEAN NOT NULL DEFAULT true,
    order_index INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_categories_active ON categories(active);
CREATE INDEX idx_categories_order ON categories(order_index);

CREATE TABLE offers (
    id SERIAL PRIMARY KEY,
    slug VARCHAR(50) UNIQUE NOT NULL,
    name VARCHAR(100) NOT NULL,
    category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
    price DECIMAL(10,2) NOT NULL,
    currency VARCHAR(3) NOT NULL DEFAULT 'EUR',
    vcpu INTEGER,
    ram_gb INTEGER,
    storage_gb INTEGER,
    bandwidth VARCHAR(100),
    features JSONB NOT NULL DEFAULT '[]'::jsonb,
    featured BOOLEAN NOT NULL DEFAULT false,
    active BOOLEAN NOT NULL DEFAULT true,
    order_index INTEGER NOT NULL DEFAULT 0,
    -- Pterodactyl resources
    pterodactyl_nest_id INTEGER,
    pterodactyl_egg_id INTEGER,
    pterodactyl_location_id INTEGER,
    memory_mb INTEGER NOT NULL DEFAULT 1024,
    cpu_limit INTEGER NOT NULL DEFAULT 100,
    disk_mb INTEGER NOT NULL DEFAULT 10240,
    swap_mb INTEGER NOT NULL DEFAULT 0,
    io INTEGER NOT NULL DEFAULT 500,
    databases INTEGER NOT NULL DEFAULT 0,
    backups INTEGER NOT NULL DEFAULT 1,
    allocations INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX idx_offers_active ON offers(active);
CREATE INDEX idx_offers_order ON offers(order_index);
CREATE INDEX idx_offers_category ON offers(category_id);

CREATE TABLE offer_locations (
    offer_id INTEGER NOT NULL REFERENCES offers(id) ON DELETE CASCADE,
    location_id INTEGER NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
    PRIMARY KEY (offer_id, location_id)
);

CREATE TABLE offer_eggs (
    id SERIAL PRIMARY KEY,
    offer_id INTEGER NOT NULL REFERENCES offers(id) ON DELETE CASCADE,
    pterodactyl_egg_id INTEGER NOT NULL,
    name VARCHAR(100) NOT NULL,
    description TEXT,
    docker_image VARCHAR(255),
    startup TEXT,
    environment JSONB NOT NULL DEFAULT '{}'::jsonb,
    order_index INTEGER NOT NULL DEFAULT 0,
    UNIQUE (offer_id, pterodactyl_egg_id)
);

CREATE INDEX idx_offer_eggs_offer ON offer_eggs(offer_id);
CREATE INDEX idx_offer_eggs_order ON offer_eggs(order_index);

CREATE TABLE offer_options (
    id SERIAL PRIMARY KEY,
    category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL,
    description TEXT,
    price DECIMAL(10,2) NOT NULL DEFAULT 0,
    type VARCHAR(20) NOT NULL DEFAULT 'addon',
    resource_type VARCHAR(20) NOT NULL DEFAULT 'ram',
    min_value INTEGER NOT NULL DEFAULT 0,
    max_value INTEGER NOT NULL DEFAULT 0,
    step_value INTEGER NOT NULL DEFAULT 1,
    price_per_unit DECIMAL(10,2) NOT NULL DEFAULT 0,
    active BOOLEAN NOT NULL DEFAULT true,
    order_index INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_offer_options_category ON offer_options(category_id);
CREATE INDEX idx_offer_options_active ON offer_options(active);

CREATE TABLE content_blocks (
    id SERIAL PRIMARY KEY,
    key VARCHAR(100) UNIQUE NOT NULL,
    value TEXT,
    label VARCHAR(255) NOT NULL,
    type VARCHAR(20) NOT NULL DEFAULT 'text' CHECK (type IN ('text', 'textarea', 'html')),
    updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_content_key ON content_blocks(key);

CREATE TABLE servers (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL,
    offer_slug VARCHAR(50) NOT NULL,
    location_id INTEGER NOT NULL REFERENCES locations(id),
    status VARCHAR(20) NOT NULL DEFAULT 'running',
    ip_address VARCHAR(45),
    pterodactyl_server_id VARCHAR(50),
    pterodactyl_uuid VARCHAR(50),
    pterodactyl_allocation_id INTEGER,
    months INTEGER NOT NULL DEFAULT 1,
    -- Échéance de l'abonnement : NULL = serveur sans limite de durée.
    -- Passée cette date, le serveur est suspendu puis supprimé (voir lib/maintenance.js).
    expires_at TIMESTAMP,
    -- Ressources propres au serveur (voir db/add-server-resources.sql).
    -- NULL = valeur héritée de l'offre ; renseignées lors d'un réglage manuel.
    memory_mb INTEGER,
    cpu_limit INTEGER,
    disk_mb INTEGER,
    swap_mb INTEGER,
    io INTEGER,
    databases INTEGER,
    backups INTEGER,
    allocations INTEGER,
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_servers_user ON servers(user_id);
CREATE INDEX idx_servers_expires_at ON servers(expires_at);

CREATE TABLE invoices (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    server_id INTEGER REFERENCES servers(id) ON DELETE SET NULL,
    invoice_number VARCHAR(50) UNIQUE NOT NULL,
    amount DECIMAL(10,2) NOT NULL,
    currency VARCHAR(3) NOT NULL DEFAULT 'EUR',
    status VARCHAR(20) NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid', 'paid', 'cancelled')),
    description TEXT,
    items JSONB NOT NULL DEFAULT '[]'::jsonb,
    due_date DATE NOT NULL,
    paid_at TIMESTAMP,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    -- Données de déploiement en attente (flux "paiement avant déploiement") :
    -- { offer_slug, location_id, server_name, months, extras, promo_code }
    pending_deployment JSONB DEFAULT NULL
);

CREATE INDEX idx_invoices_user ON invoices(user_id);
CREATE INDEX idx_invoices_server ON invoices(server_id);
CREATE INDEX idx_invoices_status ON invoices(status);

CREATE TABLE promo_codes (
    id SERIAL PRIMARY KEY,
    code VARCHAR(50) UNIQUE NOT NULL,
    discount_type VARCHAR(10) NOT NULL CHECK (discount_type IN ('percent', 'fixed')),
    discount_value DECIMAL(10,2) NOT NULL,
    max_uses INTEGER DEFAULT NULL,
    used_count INTEGER NOT NULL DEFAULT 0,
    active BOOLEAN NOT NULL DEFAULT true,
    valid_from TIMESTAMP NULL,
    valid_to TIMESTAMP NULL,
    applicable_offer_slug VARCHAR(50) NULL,
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_promo_codes_code ON promo_codes(code);
CREATE INDEX idx_promo_codes_active ON promo_codes(active);

CREATE TABLE billing_periods (
    id SERIAL PRIMARY KEY,
    months INTEGER NOT NULL UNIQUE CHECK (months > 0),
    name VARCHAR(50) NOT NULL,
    discount_percent DECIMAL(5,2) NOT NULL DEFAULT 0,
    active BOOLEAN NOT NULL DEFAULT true,
    order_index INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_billing_periods_active ON billing_periods(active);
CREATE INDEX idx_billing_periods_order ON billing_periods(order_index);

CREATE TABLE settings (
    key VARCHAR(100) PRIMARY KEY,
    value TEXT,
    updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE tickets (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    subject VARCHAR(255) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved', 'closed')),
    priority VARCHAR(20) NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
    assigned_to_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_tickets_user ON tickets(user_id);
CREATE INDEX idx_tickets_status ON tickets(status);
CREATE INDEX idx_tickets_assigned ON tickets(assigned_to_user_id);

CREATE TABLE ticket_messages (
    id SERIAL PRIMARY KEY,
    ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    message TEXT NOT NULL,
    is_internal BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_ticket_messages_ticket ON ticket_messages(ticket_id);

CREATE TABLE pdf_templates (
    key VARCHAR(100) PRIMARY KEY,
    template_html TEXT NOT NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

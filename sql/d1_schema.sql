CREATE TABLE IF NOT EXISTS sinistros (
    boat_nro TEXT PRIMARY KEY,
    dia_da_semana TEXT,
    data_sinistro TEXT NOT NULL,
    hora_sinistro TEXT,
    tecnico_responsavel TEXT,
    vitima TEXT NOT NULL DEFAULT 'nao_informado'
        CHECK (vitima IN ('nao', 'sim_nao_fatal', 'sim_fatal', 'nao_informado')),
    local_raw TEXT NOT NULL,
    local_normalizado TEXT NOT NULL,
    lat_auto REAL,
    lon_auto REAL,
    precisao_auto TEXT,
    geocoding_provider TEXT,
    lat_final REAL,
    lon_final REAL,
    status_revisao TEXT NOT NULL DEFAULT 'pendente'
        CHECK (status_revisao IN ('pendente', 'sem_localizacao', 'aprovado', 'rejeitado')),
    revisado_por_humano INTEGER NOT NULL DEFAULT 0 CHECK (revisado_por_humano IN (0, 1)),
    revisado_por TEXT,
    observacao_revisao TEXT,
    revisado_em TEXT,
    arquivo_origem TEXT,
    criado_em TEXT NOT NULL DEFAULT (datetime('now')),
    atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_sinistros_data ON sinistros (data_sinistro);
CREATE INDEX IF NOT EXISTS idx_sinistros_status ON sinistros (status_revisao);
CREATE INDEX IF NOT EXISTS idx_sinistros_vitima ON sinistros (vitima);

CREATE TABLE IF NOT EXISTS log_revisoes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    boat_nro TEXT NOT NULL REFERENCES sinistros (boat_nro) ON DELETE CASCADE,
    lat_anterior REAL,
    lon_anterior REAL,
    lat_nova REAL NOT NULL,
    lon_nova REAL NOT NULL,
    revisado_por TEXT NOT NULL,
    criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_log_revisoes_boat ON log_revisoes (boat_nro, criado_em);

CREATE TABLE IF NOT EXISTS arquivos_r2 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    r2_key TEXT NOT NULL UNIQUE,
    arquivo_nome TEXT NOT NULL,
    hash_sha256 TEXT NOT NULL UNIQUE,
    tamanho_bytes INTEGER NOT NULL,
    qtd_linhas INTEGER NOT NULL,
    enviado_por TEXT,
    enviado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS cache_geocoding (
    local_normalizado TEXT PRIMARY KEY,
    lat REAL,
    lon REAL,
    endereco_formatado TEXT,
    precisao TEXT,
    provider TEXT NOT NULL,
    consultado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

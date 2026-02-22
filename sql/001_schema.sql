BEGIN;

CREATE TABLE IF NOT EXISTS breeds (
    breed_id BIGSERIAL PRIMARY KEY,
    breed_name TEXT NOT NULL,
    breed_name_norm TEXT NOT NULL UNIQUE,
    akc_url TEXT,
    image_url TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS breed_aliases (
    alias_id BIGSERIAL PRIMARY KEY,
    breed_id BIGINT NOT NULL REFERENCES breeds (breed_id) ON DELETE CASCADE,
    alias_name TEXT NOT NULL,
    alias_name_norm TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS traits (
    trait_id BIGSERIAL PRIMARY KEY,
    trait_name TEXT NOT NULL UNIQUE,
    trait_code TEXT NOT NULL UNIQUE,
    value_type TEXT NOT NULL CHECK (value_type IN ('ordinal', 'categorical')),
    min_value INT,
    max_value INT,
    low_label TEXT,
    high_label TEXT,
    description TEXT
);

CREATE TABLE IF NOT EXISTS trait_options (
    trait_option_id BIGSERIAL PRIMARY KEY,
    trait_id BIGINT NOT NULL REFERENCES traits (trait_id) ON DELETE CASCADE,
    option_value TEXT NOT NULL,
    option_value_norm TEXT NOT NULL,
    UNIQUE (trait_id, option_value_norm)
);

CREATE TABLE IF NOT EXISTS breed_trait_ordinal (
    breed_id BIGINT NOT NULL REFERENCES breeds (breed_id) ON DELETE CASCADE,
    trait_id BIGINT NOT NULL REFERENCES traits (trait_id) ON DELETE CASCADE,
    score INT NOT NULL CHECK (score BETWEEN 1 AND 5),
    PRIMARY KEY (breed_id, trait_id)
);

CREATE TABLE IF NOT EXISTS breed_trait_categorical (
    breed_id BIGINT NOT NULL REFERENCES breeds (breed_id) ON DELETE CASCADE,
    trait_id BIGINT NOT NULL REFERENCES traits (trait_id) ON DELETE CASCADE,
    trait_option_id BIGINT NOT NULL REFERENCES trait_options (trait_option_id) ON DELETE RESTRICT,
    PRIMARY KEY (breed_id, trait_id)
);

CREATE TABLE IF NOT EXISTS breed_rank_history (
    breed_id BIGINT NOT NULL REFERENCES breeds (breed_id) ON DELETE CASCADE,
    rank_year INT NOT NULL,
    rank_value INT,
    PRIMARY KEY (breed_id, rank_year)
);

CREATE TABLE IF NOT EXISTS questionnaires (
    questionnaire_id BIGSERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    version INT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (name, version)
);

CREATE TABLE IF NOT EXISTS questions (
    question_id BIGSERIAL PRIMARY KEY,
    questionnaire_id BIGINT NOT NULL REFERENCES questionnaires (questionnaire_id) ON DELETE CASCADE,
    prompt TEXT NOT NULL,
    response_type TEXT NOT NULL CHECK (response_type IN ('likert', 'single_select', 'multi_select')),
    weight_default NUMERIC(8, 4) NOT NULL DEFAULT 1.0,
    display_order INT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS question_trait_map (
    question_id BIGINT NOT NULL REFERENCES questions (question_id) ON DELETE CASCADE,
    trait_id BIGINT NOT NULL REFERENCES traits (trait_id) ON DELETE CASCADE,
    mapping_mode TEXT NOT NULL CHECK (mapping_mode IN ('target_high', 'target_low', 'target_value', 'allowed_values')),
    weight_override NUMERIC(8, 4),
    PRIMARY KEY (question_id, trait_id)
);

CREATE TABLE IF NOT EXISTS question_option_map (
    question_id BIGINT NOT NULL REFERENCES questions (question_id) ON DELETE CASCADE,
    trait_option_id BIGINT NOT NULL REFERENCES trait_options (trait_option_id) ON DELETE CASCADE,
    is_allowed BOOLEAN NOT NULL DEFAULT TRUE,
    preference_weight NUMERIC(8, 4) NOT NULL DEFAULT 1.0,
    PRIMARY KEY (question_id, trait_option_id)
);

CREATE TABLE IF NOT EXISTS model_registry (
    model_id BIGSERIAL PRIMARY KEY,
    model_name TEXT NOT NULL UNIQUE,
    model_type TEXT NOT NULL DEFAULT 'tfjs_layers',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS model_artifacts (
    artifact_id BIGSERIAL PRIMARY KEY,
    model_id BIGINT NOT NULL REFERENCES model_registry (model_id) ON DELETE CASCADE,
    version INT NOT NULL,
    model_topology JSONB,
    weight_specs JSONB,
    weight_data_base64 TEXT,
    vector_schema JSONB,
    metadata JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (model_id, version)
);

CREATE INDEX IF NOT EXISTS idx_breed_rank_year ON breed_rank_history (rank_year, rank_value);
CREATE INDEX IF NOT EXISTS idx_questions_questionnaire ON questions (questionnaire_id, display_order);

COMMIT;

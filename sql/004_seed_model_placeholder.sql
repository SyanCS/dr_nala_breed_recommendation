BEGIN;

INSERT INTO model_registry (model_name, model_type, is_active)
VALUES ('dog_breed_ranker', 'tfjs_layers', TRUE)
ON CONFLICT (model_name) DO UPDATE
SET is_active = EXCLUDED.is_active;

INSERT INTO model_artifacts (
    model_id,
    version,
    model_topology,
    weight_specs,
    weight_data_base64,
    vector_schema,
    metadata
)
SELECT
    mr.model_id,
    1,
    NULL,
    NULL,
    NULL,
    jsonb_build_object(
        'status', 'pending_artifacts',
        'notes', 'Upload trained model topology/weights to enable tfjs inference.'
    ),
    jsonb_build_object(
        'seeded_at', NOW(),
        'source', 'sql/004_seed_model_placeholder.sql'
    )
FROM model_registry mr
WHERE mr.model_name = 'dog_breed_ranker'
ON CONFLICT (model_id, version) DO NOTHING;

COMMIT;

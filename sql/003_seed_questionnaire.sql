BEGIN;

INSERT INTO questionnaires (name, version, is_active)
VALUES ('Dog Breed Fit Questionnaire', 1, TRUE)
ON CONFLICT (name, version) DO NOTHING;

WITH active_q AS (
    SELECT questionnaire_id
    FROM questionnaires
    WHERE name = 'Dog Breed Fit Questionnaire' AND version = 1
)
INSERT INTO questions (
    questionnaire_id,
    prompt,
    response_type,
    weight_default,
    display_order
)
SELECT
    q.questionnaire_id,
    CASE
        WHEN t.value_type = 'ordinal'
            THEN 'How important is "' || t.trait_name || '" for your ideal dog?'
        ELSE 'Which option do you prefer for "' || t.trait_name || '"?'
    END AS prompt,
    CASE
        WHEN t.value_type = 'ordinal' THEN 'likert'
        ELSE 'single_select'
    END AS response_type,
    CASE
        WHEN t.trait_code IN ('coat_length', 'coat_type') THEN 1.6
        ELSE 1.0
    END,
    ROW_NUMBER() OVER (ORDER BY t.trait_name)
FROM traits t
CROSS JOIN active_q q
WHERE NOT EXISTS (
    SELECT 1
    FROM questions qq
    WHERE qq.questionnaire_id = q.questionnaire_id
      AND qq.prompt = CASE
        WHEN t.value_type = 'ordinal'
            THEN 'How important is "' || t.trait_name || '" for your ideal dog?'
        ELSE 'Which option do you prefer for "' || t.trait_name || '"?'
      END
);

WITH active_q AS (
    SELECT questionnaire_id
    FROM questionnaires
    WHERE name = 'Dog Breed Fit Questionnaire' AND version = 1
),
q_traits AS (
    SELECT
        qq.question_id,
        t.trait_id,
        t.value_type
    FROM questions qq
    JOIN active_q aq ON aq.questionnaire_id = qq.questionnaire_id
    JOIN traits t
      ON qq.prompt LIKE '%' || t.trait_name || '%'
)
INSERT INTO question_trait_map (question_id, trait_id, mapping_mode)
SELECT
    qt.question_id,
    qt.trait_id,
    CASE
        WHEN qt.value_type = 'ordinal' THEN 'target_value'
        ELSE 'target_value'
    END AS mapping_mode
FROM q_traits qt
ON CONFLICT (question_id, trait_id) DO NOTHING;

WITH active_q AS (
    SELECT questionnaire_id
    FROM questionnaires
    WHERE name = 'Dog Breed Fit Questionnaire' AND version = 1
)
UPDATE questions q
SET weight_default = CASE
    WHEN t.trait_code IN ('coat_length', 'coat_type') THEN 1.6
    ELSE 1.0
END
FROM question_trait_map qtm
JOIN traits t ON t.trait_id = qtm.trait_id
JOIN active_q aq ON aq.questionnaire_id = q.questionnaire_id
WHERE q.question_id = qtm.question_id;

WITH active_q AS (
    SELECT questionnaire_id
    FROM questionnaires
    WHERE name = 'Dog Breed Fit Questionnaire' AND version = 1
),
cat_questions AS (
    SELECT
        q.question_id,
        t.trait_id
    FROM questions q
    JOIN active_q aq ON aq.questionnaire_id = q.questionnaire_id
    JOIN traits t ON q.prompt LIKE '%' || t.trait_name || '%'
    WHERE t.value_type = 'categorical'
)
INSERT INTO question_option_map (question_id, trait_option_id, is_allowed, preference_weight)
SELECT
    cq.question_id,
    o.trait_option_id,
    TRUE,
    1.0
FROM cat_questions cq
JOIN trait_options o ON o.trait_id = cq.trait_id
ON CONFLICT (question_id, trait_option_id) DO NOTHING;

COMMIT;

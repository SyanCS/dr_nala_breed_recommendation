-- Run with:
--   psql "$DATABASE_URL" -f sql/001_schema.sql
--   psql "$DATABASE_URL" -f sql/002_seed_dog_breeds.sql
--   psql "$DATABASE_URL" -f sql/003_seed_questionnaire.sql
--   psql "$DATABASE_URL" -f sql/004_seed_model_placeholder.sql

BEGIN;

CREATE TABLE IF NOT EXISTS stg_breed_traits (
    "Breed" TEXT,
    "Affectionate With Family" TEXT,
    "Good With Young Children" TEXT,
    "Good With Other Dogs" TEXT,
    "Shedding Level" TEXT,
    "Coat Grooming Frequency" TEXT,
    "Drooling Level" TEXT,
    "Coat Type" TEXT,
    "Coat Length" TEXT,
    "Openness To Strangers" TEXT,
    "Playfulness Level" TEXT,
    "Watchdog/Protective Nature" TEXT,
    "Adaptability Level" TEXT,
    "Trainability Level" TEXT,
    "Energy Level" TEXT,
    "Barking Level" TEXT,
    "Mental Stimulation Needs" TEXT
);

CREATE TABLE IF NOT EXISTS stg_breed_traits_long (
    "Breed" TEXT,
    "Trait" TEXT,
    "Trait_Score" TEXT
);

CREATE TABLE IF NOT EXISTS stg_breed_rank (
    "Breed" TEXT,
    "2013 Rank" TEXT,
    "2014 Rank" TEXT,
    "2015 Rank" TEXT,
    "2016 Rank" TEXT,
    "2017 Rank" TEXT,
    "2018 Rank" TEXT,
    "2019 Rank" TEXT,
    "2020 Rank" TEXT,
    "links" TEXT,
    "Image" TEXT
);

CREATE TABLE IF NOT EXISTS stg_trait_description (
    "Trait" TEXT,
    "Trait_1" TEXT,
    "Trait_5" TEXT,
    "Description" TEXT
);

TRUNCATE TABLE
    stg_breed_traits,
    stg_breed_traits_long,
    stg_breed_rank,
    stg_trait_description;

COMMIT;

\copy stg_breed_traits FROM 'dog_breeds/breed_traits.csv' WITH (FORMAT csv, HEADER true)
\copy stg_breed_traits_long FROM 'dog_breeds/breed_traits_long.csv' WITH (FORMAT csv, HEADER true)
\copy stg_breed_rank FROM 'dog_breeds/breed_rank.csv' WITH (FORMAT csv, HEADER true)
\copy stg_trait_description FROM 'dog_breeds/trait_description.csv' WITH (FORMAT csv, HEADER true)

BEGIN;

CREATE OR REPLACE FUNCTION normalize_breed_name(input_text TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
    SELECT trim(
        regexp_replace(
            replace(replace(replace(lower(coalesce(input_text, '')), chr(160), ' '), '’', ''''), '`', ''''),
            '\s+',
            ' ',
            'g'
        )
    );
$$;

WITH breed_names AS (
    SELECT "Breed" AS raw_name FROM stg_breed_traits
    UNION
    SELECT "Breed" AS raw_name FROM stg_breed_rank
),
normalized AS (
    SELECT
        raw_name,
        CASE
            WHEN normalize_breed_name(raw_name) = normalize_breed_name('Cirnechi dell Etna')
                THEN normalize_breed_name('Cirnechi dell''Etna')
            ELSE normalize_breed_name(raw_name)
        END AS breed_name_norm
    FROM breed_names
)
INSERT INTO breeds (breed_name, breed_name_norm)
SELECT DISTINCT ON (breed_name_norm)
    raw_name,
    breed_name_norm
FROM normalized
WHERE breed_name_norm <> ''
ON CONFLICT (breed_name_norm) DO NOTHING;

INSERT INTO breed_aliases (breed_id, alias_name, alias_name_norm)
SELECT
    b.breed_id,
    n.raw_name,
    normalize_breed_name(n.raw_name)
FROM (
    SELECT DISTINCT "Breed" AS raw_name FROM stg_breed_traits
    UNION
    SELECT DISTINCT "Breed" AS raw_name FROM stg_breed_rank
) n
JOIN breeds b
    ON b.breed_name_norm = CASE
        WHEN normalize_breed_name(n.raw_name) = normalize_breed_name('Cirnechi dell Etna')
            THEN normalize_breed_name('Cirnechi dell''Etna')
        ELSE normalize_breed_name(n.raw_name)
    END
ON CONFLICT (alias_name_norm) DO NOTHING;

UPDATE breeds b
SET
    akc_url = r."links",
    image_url = r."Image"
FROM stg_breed_rank r
WHERE b.breed_name_norm = CASE
    WHEN normalize_breed_name(r."Breed") = normalize_breed_name('Cirnechi dell Etna')
        THEN normalize_breed_name('Cirnechi dell''Etna')
    ELSE normalize_breed_name(r."Breed")
END;

INSERT INTO traits (
    trait_name,
    trait_code,
    value_type,
    min_value,
    max_value,
    low_label,
    high_label,
    description
)
SELECT
    td."Trait",
    regexp_replace(lower(td."Trait"), '[^a-z0-9]+', '_', 'g') AS trait_code,
    CASE
        WHEN td."Trait" IN ('Coat Type', 'Coat Length') THEN 'categorical'
        ELSE 'ordinal'
    END AS value_type,
    CASE WHEN td."Trait" IN ('Coat Type', 'Coat Length') THEN NULL ELSE 1 END AS min_value,
    CASE WHEN td."Trait" IN ('Coat Type', 'Coat Length') THEN NULL ELSE 5 END AS max_value,
    NULLIF(td."Trait_1", '-') AS low_label,
    NULLIF(td."Trait_5", '-') AS high_label,
    td."Description"
FROM stg_trait_description td
ON CONFLICT (trait_name) DO UPDATE
SET
    trait_code = EXCLUDED.trait_code,
    value_type = EXCLUDED.value_type,
    min_value = EXCLUDED.min_value,
    max_value = EXCLUDED.max_value,
    low_label = EXCLUDED.low_label,
    high_label = EXCLUDED.high_label,
    description = EXCLUDED.description;

INSERT INTO trait_options (trait_id, option_value, option_value_norm)
SELECT DISTINCT
    t.trait_id,
    l."Trait_Score" AS option_value,
    normalize_breed_name(l."Trait_Score") AS option_value_norm
FROM stg_breed_traits_long l
JOIN traits t ON t.trait_name = l."Trait"
WHERE t.value_type = 'categorical'
  AND normalize_breed_name(l."Trait_Score") <> ''
  AND normalize_breed_name(l."Trait_Score") <> normalize_breed_name('Plott Hounds')
ON CONFLICT (trait_id, option_value_norm) DO NOTHING;

INSERT INTO breed_trait_ordinal (breed_id, trait_id, score)
SELECT
    b.breed_id,
    t.trait_id,
    l."Trait_Score"::INT AS score
FROM stg_breed_traits_long l
JOIN traits t
    ON t.trait_name = l."Trait"
   AND t.value_type = 'ordinal'
JOIN breeds b
    ON b.breed_name_norm = CASE
        WHEN normalize_breed_name(l."Breed") = normalize_breed_name('Cirnechi dell Etna')
            THEN normalize_breed_name('Cirnechi dell''Etna')
        ELSE normalize_breed_name(l."Breed")
    END
WHERE l."Trait_Score" ~ '^[0-9]+$'
  AND l."Trait_Score"::INT BETWEEN 1 AND 5
ON CONFLICT (breed_id, trait_id) DO UPDATE
SET score = EXCLUDED.score;

INSERT INTO breed_trait_categorical (breed_id, trait_id, trait_option_id)
SELECT
    b.breed_id,
    t.trait_id,
    o.trait_option_id
FROM stg_breed_traits_long l
JOIN traits t
    ON t.trait_name = l."Trait"
   AND t.value_type = 'categorical'
JOIN breeds b
    ON b.breed_name_norm = CASE
        WHEN normalize_breed_name(l."Breed") = normalize_breed_name('Cirnechi dell Etna')
            THEN normalize_breed_name('Cirnechi dell''Etna')
        ELSE normalize_breed_name(l."Breed")
    END
JOIN trait_options o
    ON o.trait_id = t.trait_id
   AND o.option_value_norm = normalize_breed_name(l."Trait_Score")
WHERE normalize_breed_name(l."Trait_Score") <> ''
  AND normalize_breed_name(l."Trait_Score") <> normalize_breed_name('Plott Hounds')
ON CONFLICT (breed_id, trait_id) DO UPDATE
SET trait_option_id = EXCLUDED.trait_option_id;

INSERT INTO breed_rank_history (breed_id, rank_year, rank_value)
SELECT
    b.breed_id,
    yr.rank_year,
    CASE
        WHEN yr.rank_raw ILIKE 'NA' OR yr.rank_raw = '' THEN NULL
        ELSE yr.rank_raw::INT
    END AS rank_value
FROM stg_breed_rank r
JOIN breeds b
    ON b.breed_name_norm = CASE
        WHEN normalize_breed_name(r."Breed") = normalize_breed_name('Cirnechi dell Etna')
            THEN normalize_breed_name('Cirnechi dell''Etna')
        ELSE normalize_breed_name(r."Breed")
    END
CROSS JOIN LATERAL (
    VALUES
        (2013, r."2013 Rank"),
        (2014, r."2014 Rank"),
        (2015, r."2015 Rank"),
        (2016, r."2016 Rank"),
        (2017, r."2017 Rank"),
        (2018, r."2018 Rank"),
        (2019, r."2019 Rank"),
        (2020, r."2020 Rank")
) AS yr(rank_year, rank_raw)
ON CONFLICT (breed_id, rank_year) DO UPDATE
SET rank_value = EXCLUDED.rank_value;

COMMIT;

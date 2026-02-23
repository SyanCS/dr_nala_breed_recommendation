import 'dotenv/config';
import * as tf from '@tensorflow/tfjs-node';
import pg from 'pg';

const { Pool } = pg;

const MODEL_NAME = 'dog_breed_ranker';
const SYNTHETIC_PROFILES_PER_BREED = Number(process.env.TRAIN_SYNTHETIC_PROFILES_PER_BREED || 24);
const NEGATIVE_SAMPLES_PER_POSITIVE = Number(process.env.TRAIN_NEGATIVES_PER_POSITIVE || 2);
const EPOCHS = Number(process.env.TRAIN_EPOCHS || 35);
const BATCH_SIZE = Number(process.env.TRAIN_BATCH_SIZE || 128);

function assertEnv() {
    if (!process.env.DATABASE_URL) {
        throw new Error('DATABASE_URL is required. Set it in .env before running training.');
    }
}

function normalizeOrdinal(raw, min = 1, max = 5) {
    return (raw - min) / ((max - min) || 1);
}

function clamp01(value) {
    return Math.max(0, Math.min(1, value));
}

function randomChoice(list) {
    return list[Math.floor(Math.random() * list.length)];
}

function makeGaussianNoise(stdDev = 0.08) {
    let u = 0;
    let v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    const z = Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
    return z * stdDev;
}

async function loadTraitCatalog(pool) {
    const [traitsResult, optionsResult] = await Promise.all([
        pool.query(`
            SELECT
                trait_id,
                trait_name,
                trait_code,
                value_type,
                min_value,
                max_value
            FROM traits
            ORDER BY trait_name;
        `),
        pool.query(`
            SELECT
                trait_option_id,
                trait_id,
                option_value
            FROM trait_options
            ORDER BY trait_id, option_value;
        `),
    ]);

    const optionsByTraitId = new Map();
    for (const row of optionsResult.rows) {
        const list = optionsByTraitId.get(row.trait_id) || [];
        list.push({
            traitOptionId: Number(row.trait_option_id),
            value: row.option_value,
        });
        optionsByTraitId.set(row.trait_id, list);
    }

    const traits = traitsResult.rows.map((row) => ({
        traitId: Number(row.trait_id),
        traitName: row.trait_name,
        traitCode: row.trait_code,
        valueType: row.value_type,
        minValue: row.min_value === null ? null : Number(row.min_value),
        maxValue: row.max_value === null ? null : Number(row.max_value),
        options: optionsByTraitId.get(row.trait_id) || [],
    }));

    return traits;
}

async function loadActiveQuestionWeights(pool) {
    const { rows } = await pool.query(`
        SELECT
            t.trait_code,
            COALESCE(qtm.weight_override, q.weight_default, 1.0) AS effective_weight
        FROM questions q
        JOIN question_trait_map qtm ON qtm.question_id = q.question_id
        JOIN traits t ON t.trait_id = qtm.trait_id
        WHERE q.questionnaire_id = (
            SELECT questionnaire_id
            FROM questionnaires
            WHERE is_active = TRUE
            ORDER BY version DESC
            LIMIT 1
        );
    `);

    return Object.fromEntries(
        rows.map((row) => [row.trait_code, Number(row.effective_weight || 1)]),
    );
}

async function loadBreedsWithTraits(pool) {
    const [breedsResult, ordinalResult, categoricalResult] = await Promise.all([
        pool.query(`
            WITH rank_2020 AS (
                SELECT breed_id, rank_value
                FROM breed_rank_history
                WHERE rank_year = 2020
            )
            SELECT
                b.breed_id,
                b.breed_name,
                COALESCE(r.rank_value, 9999) AS rank_2020
            FROM breeds b
            LEFT JOIN rank_2020 r ON r.breed_id = b.breed_id
            ORDER BY rank_2020, b.breed_name;
        `),
        pool.query(`
            SELECT
                bto.breed_id,
                t.trait_code,
                bto.score::INT AS score
            FROM breed_trait_ordinal bto
            JOIN traits t ON t.trait_id = bto.trait_id;
        `),
        pool.query(`
            SELECT
                btc.breed_id,
                t.trait_code,
                o.option_value
            FROM breed_trait_categorical btc
            JOIN traits t ON t.trait_id = btc.trait_id
            JOIN trait_options o ON o.trait_option_id = btc.trait_option_id;
        `),
    ]);

    const traitMapByBreedId = new Map();
    for (const row of ordinalResult.rows) {
        const current = traitMapByBreedId.get(row.breed_id) || {};
        current[row.trait_code] = Number(row.score);
        traitMapByBreedId.set(row.breed_id, current);
    }
    for (const row of categoricalResult.rows) {
        const current = traitMapByBreedId.get(row.breed_id) || {};
        current[row.trait_code] = row.option_value;
        traitMapByBreedId.set(row.breed_id, current);
    }

    return breedsResult.rows.map((row) => ({
        breedId: Number(row.breed_id),
        name: row.breed_name,
        rank2020: Number(row.rank_2020),
        traits: traitMapByBreedId.get(row.breed_id) || {},
    }));
}

function makeFeatureWeights(schema, questionWeightsByTraitCode = {}) {
    const weights = Array(schema.vectorSize).fill(1);

    schema.ordinalTraitCodes.forEach((traitCode, index) => {
        weights[index] = Number(questionWeightsByTraitCode[traitCode] || 1);
    });

    let cursor = schema.ordinalTraitCodes.length;
    for (const trait of schema.categoricalTraitCodes) {
        const traitWeight = Number(questionWeightsByTraitCode[trait.traitCode] || 1);
        for (let i = 0; i < trait.options.length; i += 1) {
            weights[cursor + i] = traitWeight;
        }
        cursor += trait.options.length;
    }

    return weights;
}

function applyFeatureWeights(vector, featureWeights) {
    return vector.map((value, index) => value * Number(featureWeights[index] || 1));
}

function vectorizeBreeds(traits, breeds, questionWeightsByTraitCode = {}) {
    const ordinalTraits = traits.filter((t) => t.valueType === 'ordinal');
    const categoricalTraits = traits.filter((t) => t.valueType === 'categorical');

    const categoricalIndex = new Map();
    let offset = ordinalTraits.length;
    for (const trait of categoricalTraits) {
        const indexByOption = new Map();
        for (const option of trait.options) {
            indexByOption.set(option.value, offset);
            offset += 1;
        }
        categoricalIndex.set(trait.traitCode, indexByOption);
    }

    const vectorSize = offset;

    const vectorized = breeds.map((breed) => {
        const vector = Array(vectorSize).fill(0);

        ordinalTraits.forEach((trait, index) => {
            const raw = breed.traits[trait.traitCode];
            if (typeof raw === 'number') {
                vector[index] = normalizeOrdinal(raw, trait.minValue ?? 1, trait.maxValue ?? 5);
            }
        });

        categoricalTraits.forEach((trait) => {
            const value = breed.traits[trait.traitCode];
            const position = categoricalIndex.get(trait.traitCode)?.get(value);
            if (typeof position === 'number') {
                vector[position] = 1;
            }
        });

        return { ...breed, vector };
    });

    const schema = {
        vectorSize,
        ordinalTraitCodes: ordinalTraits.map((t) => t.traitCode),
        categoricalTraitCodes: categoricalTraits.map((t) => ({
            traitCode: t.traitCode,
            options: t.options.map((o) => o.value),
        })),
    };
    schema.featureWeights = makeFeatureWeights(schema, questionWeightsByTraitCode);
    schema.traitWeightsByCode = questionWeightsByTraitCode;

    return {
        vectorizedBreeds: vectorized,
        schema,
    };
}

function makeSyntheticUserVector(baseVector, schema) {
    const user = [...baseVector];

    for (let i = 0; i < schema.ordinalTraitCodes.length; i += 1) {
        user[i] = clamp01((user[i] ?? 0) + makeGaussianNoise(0.07));
    }

    let cursor = schema.ordinalTraitCodes.length;
    for (const categoricalTrait of schema.categoricalTraitCodes) {
        const optionCount = categoricalTrait.options.length;
        if (optionCount <= 0) continue;

        const traitSlice = user.slice(cursor, cursor + optionCount);
        const activeIndex = traitSlice.findIndex((value) => value === 1);
        let chosenIndex = activeIndex >= 0 ? activeIndex : 0;

        if (Math.random() < 0.12) {
            chosenIndex = Math.floor(Math.random() * optionCount);
        }

        for (let i = 0; i < optionCount; i += 1) {
            user[cursor + i] = i === chosenIndex ? 1 : 0;
        }

        cursor += optionCount;
    }

    return user;
}

function createTrainingSamples(vectorizedBreeds, schema) {
    const xs = [];
    const ys = [];
    const featureWeights = schema.featureWeights || Array(schema.vectorSize).fill(1);

    for (const targetBreed of vectorizedBreeds) {
        for (let i = 0; i < SYNTHETIC_PROFILES_PER_BREED; i += 1) {
            const userVector = makeSyntheticUserVector(targetBreed.vector, schema);
            const weightedUserVector = applyFeatureWeights(userVector, featureWeights);
            const weightedTargetBreedVector = applyFeatureWeights(targetBreed.vector, featureWeights);

            xs.push([...weightedUserVector, ...weightedTargetBreedVector]);
            ys.push(1);

            for (let n = 0; n < NEGATIVE_SAMPLES_PER_POSITIVE; n += 1) {
                let negativeBreed = randomChoice(vectorizedBreeds);
                while (negativeBreed.breedId === targetBreed.breedId) {
                    negativeBreed = randomChoice(vectorizedBreeds);
                }
                const weightedNegativeBreedVector = applyFeatureWeights(negativeBreed.vector, featureWeights);
                xs.push([...weightedUserVector, ...weightedNegativeBreedVector]);
                ys.push(0);
            }
        }
    }

    const xTensor = tf.tensor2d(xs);
    const yTensor = tf.tensor2d(ys, [ys.length, 1]);
    return { xTensor, yTensor, sampleCount: ys.length };
}

function buildModel(inputDimension) {
    const model = tf.sequential();
    model.add(tf.layers.dense({
        inputShape: [inputDimension],
        units: 128,
        activation: 'relu',
    }));
    model.add(tf.layers.dropout({ rate: 0.2 }));
    model.add(tf.layers.dense({ units: 64, activation: 'relu' }));
    model.add(tf.layers.dense({ units: 32, activation: 'relu' }));
    model.add(tf.layers.dense({ units: 1, activation: 'sigmoid' }));

    model.compile({
        optimizer: tf.train.adam(0.001),
        loss: 'binaryCrossentropy',
        metrics: ['accuracy'],
    });

    return model;
}

async function serializeModelArtifacts(model) {
    let savedArtifacts = null;

    await model.save(tf.io.withSaveHandler(async (artifacts) => {
        savedArtifacts = artifacts;
        return {
            modelArtifactsInfo: {
                dateSaved: new Date(),
                modelTopologyType: 'JSON',
                modelTopologyBytes: JSON.stringify(artifacts.modelTopology || {}).length,
                weightDataBytes: artifacts.weightData ? artifacts.weightData.byteLength : 0,
            },
        };
    }));

    if (!savedArtifacts) {
        throw new Error('Unable to serialize model artifacts');
    }

    const weightDataBase64 = savedArtifacts.weightData
        ? Buffer.from(savedArtifacts.weightData).toString('base64')
        : null;

    return {
        modelTopology: savedArtifacts.modelTopology ?? null,
        weightSpecs: savedArtifacts.weightSpecs ?? null,
        weightDataBase64,
    };
}

async function upsertModelRegistry(pool, modelName) {
    await pool.query(`
        INSERT INTO model_registry (model_name, model_type, is_active)
        VALUES ($1, 'tfjs_layers', TRUE)
        ON CONFLICT (model_name) DO UPDATE
        SET is_active = TRUE;
    `, [modelName]);

    const { rows } = await pool.query(
        `SELECT model_id FROM model_registry WHERE model_name = $1 LIMIT 1;`,
        [modelName],
    );
    return Number(rows[0].model_id);
}

async function nextModelVersion(pool, modelId) {
    const { rows } = await pool.query(
        `SELECT COALESCE(MAX(version), 0) + 1 AS version FROM model_artifacts WHERE model_id = $1;`,
        [modelId],
    );
    return Number(rows[0].version);
}

async function main() {
    assertEnv();
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });

    try {
        const traits = await loadTraitCatalog(pool);
        const questionWeightsByTraitCode = await loadActiveQuestionWeights(pool);
        const breeds = await loadBreedsWithTraits(pool);
        if (!traits.length || !breeds.length) {
            throw new Error('Database does not have required seed data. Run sql seed scripts first.');
        }

        const { vectorizedBreeds, schema } = vectorizeBreeds(
            traits,
            breeds,
            questionWeightsByTraitCode,
        );
        const { xTensor, yTensor, sampleCount } = createTrainingSamples(vectorizedBreeds, schema);
        const model = buildModel(schema.vectorSize * 2);

        const history = await model.fit(xTensor, yTensor, {
            epochs: EPOCHS,
            batchSize: BATCH_SIZE,
            shuffle: true,
            validationSplit: 0.15,
            callbacks: {
                onEpochEnd: (epoch, logs) => {
                    const loss = logs?.loss?.toFixed(4);
                    const acc = (logs?.acc ?? logs?.accuracy ?? 0).toFixed(4);
                    console.log(`epoch=${epoch + 1} loss=${loss} acc=${acc}`);
                },
            },
        });

        const artifacts = await serializeModelArtifacts(model);
        const modelId = await upsertModelRegistry(pool, MODEL_NAME);
        const version = await nextModelVersion(pool, modelId);

        const finalLoss = history.history.loss?.at(-1) ?? null;
        const finalAccuracy = (history.history.acc?.at(-1) ?? history.history.accuracy?.at(-1)) ?? null;

        await pool.query(
            `
            INSERT INTO model_artifacts (
                model_id,
                version,
                model_topology,
                weight_specs,
                weight_data_base64,
                vector_schema,
                metadata
            )
            VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6::jsonb, $7::jsonb);
            `,
            [
                modelId,
                version,
                JSON.stringify(artifacts.modelTopology),
                JSON.stringify(artifacts.weightSpecs),
                artifacts.weightDataBase64,
                JSON.stringify(schema),
                JSON.stringify({
                    trainedAt: new Date().toISOString(),
                    syntheticProfilesPerBreed: SYNTHETIC_PROFILES_PER_BREED,
                    negativesPerPositive: NEGATIVE_SAMPLES_PER_POSITIVE,
                    epochs: EPOCHS,
                    batchSize: BATCH_SIZE,
                    sampleCount,
                    finalLoss,
                    finalAccuracy,
                    usedQuestionWeights: true,
                    note: 'Synthetic pairwise training from breed-trait vectors',
                }),
            ],
        );

        xTensor.dispose();
        yTensor.dispose();
        model.dispose();

        console.log(`Stored model '${MODEL_NAME}' version ${version} in model_artifacts.`);
    } finally {
        await pool.end();
    }
}

main().catch((error) => {
    console.error('Training failed:', error.message);
    process.exitCode = 1;
});

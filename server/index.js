import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { query } from './db.js';

const app = express();
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const externalAssetsDir = '/home/syan/.cursor/projects/home-syan-dr-nala-breed-recommendation/assets';
const port = Number(process.env.PORT || 3000);
let activeTrainingPromise = null;

app.use(express.json({ limit: '2mb' }));
app.use(express.static(rootDir));
app.use('/external-assets', express.static(externalAssetsDir));

function runTrainingScript() {
    if (activeTrainingPromise) return activeTrainingPromise;

    const scriptPath = path.join(rootDir, 'scripts', 'train-and-store-model.js');
    activeTrainingPromise = new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [scriptPath], {
            cwd: rootDir,
            env: process.env,
            stdio: ['ignore', 'pipe', 'pipe'],
        });

        let stdout = '';
        let stderr = '';

        child.stdout.on('data', (chunk) => {
            const text = chunk.toString();
            stdout += text;
            process.stdout.write(text);
        });

        child.stderr.on('data', (chunk) => {
            const text = chunk.toString();
            stderr += text;
            process.stderr.write(text);
        });

        child.on('close', (code) => {
            activeTrainingPromise = null;
            if (code === 0) {
                resolve({
                    ok: true,
                    message: 'Model training finished successfully.',
                    logs: stdout.trim().split('\n').slice(-20),
                });
                return;
            }

            reject(new Error(
                `Training script failed with exit code ${code}. ${stderr || stdout}`.trim(),
            ));
        });
    });

    return activeTrainingPromise;
}

const TRAIT_QUERY = `
    SELECT
        t.trait_id,
        t.trait_name,
        t.trait_code,
        t.value_type,
        t.min_value,
        t.max_value,
        t.low_label,
        t.high_label,
        t.description
    FROM traits t
    ORDER BY t.trait_name;
`;

const CATEGORICAL_OPTIONS_QUERY = `
    SELECT
        o.trait_option_id,
        o.trait_id,
        o.option_value
    FROM trait_options o
    ORDER BY o.trait_id, o.option_value;
`;

async function getTraitCatalog() {
    const [traitResult, optionResult] = await Promise.all([
        query(TRAIT_QUERY),
        query(CATEGORICAL_OPTIONS_QUERY),
    ]);

    const optionsByTrait = optionResult.rows.reduce((acc, row) => {
        const list = acc.get(row.trait_id) || [];
        list.push({
            traitOptionId: row.trait_option_id,
            value: row.option_value,
        });
        acc.set(row.trait_id, list);
        return acc;
    }, new Map());

    return traitResult.rows.map((row) => ({
        traitId: row.trait_id,
        traitName: row.trait_name,
        traitCode: row.trait_code,
        valueType: row.value_type,
        minValue: row.min_value,
        maxValue: row.max_value,
        lowLabel: row.low_label,
        highLabel: row.high_label,
        description: row.description,
        options: optionsByTrait.get(row.trait_id) || [],
    }));
}

async function getQuestionnaire() {
    const questionnaireResult = await query(`
        SELECT questionnaire_id, name, version
        FROM questionnaires
        WHERE is_active = TRUE
        ORDER BY version DESC
        LIMIT 1;
    `);

    if (!questionnaireResult.rows.length) {
        return null;
    }

    const questionnaire = questionnaireResult.rows[0];
    const questionsResult = await query(
        `
        SELECT
            q.question_id,
            q.prompt,
            q.response_type,
            q.weight_default,
            q.display_order,
            t.trait_id,
            t.trait_name,
            t.trait_code,
            t.value_type,
            t.min_value,
            t.max_value,
            t.low_label,
            t.high_label,
            t.description
        FROM questions q
        JOIN question_trait_map qtm ON qtm.question_id = q.question_id
        JOIN traits t ON t.trait_id = qtm.trait_id
        WHERE q.questionnaire_id = $1
        ORDER BY q.display_order, q.question_id;
        `,
        [questionnaire.questionnaire_id],
    );

    const optionsResult = await query(
        `
        SELECT
            qom.question_id,
            qom.preference_weight,
            o.trait_option_id,
            o.option_value
        FROM question_option_map qom
        JOIN trait_options o ON o.trait_option_id = qom.trait_option_id
        WHERE qom.is_allowed = TRUE
        ORDER BY qom.question_id, o.option_value;
        `,
    );

    const optionsByQuestion = optionsResult.rows.reduce((acc, row) => {
        const list = acc.get(row.question_id) || [];
        list.push({
            traitOptionId: row.trait_option_id,
            value: row.option_value,
            weight: Number(row.preference_weight),
        });
        acc.set(row.question_id, list);
        return acc;
    }, new Map());

    const questions = questionsResult.rows.map((row) => ({
        questionId: row.question_id,
        prompt: row.prompt,
        responseType: row.response_type,
        weightDefault: Number(row.weight_default),
        trait: {
            traitId: row.trait_id,
            traitName: row.trait_name,
            traitCode: row.trait_code,
            valueType: row.value_type,
            minValue: row.min_value,
            maxValue: row.max_value,
            lowLabel: row.low_label,
            highLabel: row.high_label,
            description: row.description,
        },
        options: optionsByQuestion.get(row.question_id) || [],
    }));

    return {
        questionnaireId: questionnaire.questionnaire_id,
        name: questionnaire.name,
        version: questionnaire.version,
        questions,
    };
}

function buildVectors({ breeds, traits }) {
    const ordinalTraits = traits.filter((t) => t.valueType === 'ordinal');
    const categoricalTraits = traits.filter((t) => t.valueType === 'categorical');
    const categoricalIndex = new Map();
    let offset = ordinalTraits.length;

    for (const trait of categoricalTraits) {
        const map = new Map();
        for (const option of trait.options) {
            map.set(option.value, offset);
            offset += 1;
        }
        categoricalIndex.set(trait.traitCode, map);
    }

    const vectorSize = offset;
    const vectorSchema = {
        vectorSize,
        ordinalTraitCodes: ordinalTraits.map((t) => t.traitCode),
        categoricalTraitCodes: categoricalTraits.map((t) => ({
            traitCode: t.traitCode,
            options: t.options?.map((o) => o.value) || [],
        })),
    };

    const withVectors = breeds.map((breed) => {
        const vector = Array(vectorSize).fill(0);

        ordinalTraits.forEach((trait, i) => {
            const raw = breed.traits[trait.traitCode];
            if (typeof raw === 'number') {
                const min = trait.minValue ?? 1;
                const max = trait.maxValue ?? 5;
                vector[i] = (raw - min) / ((max - min) || 1);
            }
        });

        categoricalTraits.forEach((trait) => {
            const value = breed.traits[trait.traitCode];
            const optionIndex = categoricalIndex.get(trait.traitCode)?.get(value);
            if (typeof optionIndex === 'number') {
                vector[optionIndex] = 1;
            }
        });

        return {
            ...breed,
            vector,
        };
    });

    return { vectorSchema, breeds: withVectors };
}

async function getBreedRecords(limit = 48) {
    const [baseResult, ordinalResult, categoricalResult] = await Promise.all([
        query(
            `
            WITH rank_2020 AS (
                SELECT brh.breed_id, brh.rank_value
                FROM breed_rank_history brh
                WHERE brh.rank_year = 2020
            )
            SELECT
                b.breed_id,
                b.breed_name,
                b.akc_url,
                b.image_url,
                r.rank_value
            FROM breeds b
            LEFT JOIN rank_2020 r ON r.breed_id = b.breed_id
            ORDER BY r.rank_value NULLS LAST, b.breed_name
            LIMIT $1;
            `,
            [limit],
        ),
        query(
            `
            SELECT
                bto.breed_id,
                t.trait_code,
                bto.score::INT AS score
            FROM breed_trait_ordinal bto
            JOIN traits t ON t.trait_id = bto.trait_id;
            `,
        ),
        query(
            `
            SELECT
                btc.breed_id,
                t.trait_code,
                o.option_value
            FROM breed_trait_categorical btc
            JOIN traits t ON t.trait_id = btc.trait_id
            JOIN trait_options o ON o.trait_option_id = btc.trait_option_id;
            `,
        ),
    ]);

    const traitMap = new Map();
    for (const row of ordinalResult.rows) {
        const current = traitMap.get(row.breed_id) || {};
        current[row.trait_code] = Number(row.score);
        traitMap.set(row.breed_id, current);
    }
    for (const row of categoricalResult.rows) {
        const current = traitMap.get(row.breed_id) || {};
        current[row.trait_code] = row.option_value;
        traitMap.set(row.breed_id, current);
    }

    return baseResult.rows.map((row) => ({
        breedId: row.breed_id,
        name: row.breed_name,
        akcUrl: row.akc_url,
        imageUrl: row.image_url,
        rank2020: row.rank_value,
        traits: traitMap.get(row.breed_id) || {},
    }));
}

app.get('/api/health', async (_req, res) => {
    try {
        await query('SELECT 1;');
        res.json({ ok: true });
    } catch (error) {
        res.status(500).json({ ok: false, error: error.message });
    }
});

app.get('/api/questionnaire', async (_req, res) => {
    try {
        const questionnaire = await getQuestionnaire();
        if (!questionnaire) {
            return res.status(404).json({
                error: 'No active questionnaire found. Run sql/003_seed_questionnaire.sql.',
            });
        }
        return res.json(questionnaire);
    } catch (error) {
        return res.status(500).json({ error: error.message });
    }
});

app.get('/api/breeds', async (req, res) => {
    try {
        const limit = Math.max(1, Math.min(195, Number(req.query.limit || 48)));
        const includeVectors = String(req.query.includeVectors || 'false') === 'true';
        const traits = await getTraitCatalog();
        const breeds = await getBreedRecords(limit);

        if (!includeVectors) {
            return res.json({ traits, breeds });
        }

        const vectorized = buildVectors({ breeds, traits });
        return res.json({
            traits,
            vectorSchema: vectorized.vectorSchema,
            breeds: vectorized.breeds,
        });
    } catch (error) {
        return res.status(500).json({ error: error.message });
    }
});

app.get('/api/model/latest', async (_req, res) => {
    try {
        const result = await query(
            `
            SELECT
                ma.artifact_id,
                mr.model_name,
                ma.version,
                ma.model_topology,
                ma.weight_specs,
                ma.weight_data_base64,
                ma.vector_schema,
                ma.metadata,
                ma.created_at
            FROM model_artifacts ma
            JOIN model_registry mr ON mr.model_id = ma.model_id
            WHERE mr.is_active = TRUE
            ORDER BY ma.version DESC
            LIMIT 1;
            `,
        );

        if (!result.rows.length) {
            return res.status(404).json({
                error: 'No model artifact found. Seed sql/004_seed_model_placeholder.sql first.',
            });
        }

        const row = result.rows[0];
        return res.json({
            artifactId: row.artifact_id,
            modelName: row.model_name,
            version: row.version,
            modelTopology: row.model_topology,
            weightSpecs: row.weight_specs,
            weightDataBase64: row.weight_data_base64,
            vectorSchema: row.vector_schema,
            metadata: row.metadata,
            createdAt: row.created_at,
        });
    } catch (error) {
        return res.status(500).json({ error: error.message });
    }
});

app.post('/api/model/train', async (_req, res) => {
    try {
        const result = await runTrainingScript();
        return res.json(result);
    } catch (error) {
        return res.status(500).json({ error: error.message });
    }
});

app.post('/api/recommendations', async (req, res) => {
    try {
        const answers = req.body?.answers || {};
        const topN = Math.max(1, Math.min(50, Number(req.body?.topN || 12)));
        const [traits, breeds] = await Promise.all([getTraitCatalog(), getBreedRecords(195)]);

        const scored = breeds.map((breed) => {
            let totalScore = 0;
            let totalWeight = 0;

            for (const trait of traits) {
                const answer = answers[trait.traitCode];
                if (answer === undefined || answer === null || answer === '') continue;

                const weight = Number(req.body?.weights?.[trait.traitCode] || 1);
                const breedValue = breed.traits[trait.traitCode];
                if (breedValue === undefined || breedValue === null) continue;

                if (trait.valueType === 'ordinal') {
                    const numericAnswer = Number(answer);
                    if (!Number.isFinite(numericAnswer)) continue;
                    const min = trait.minValue ?? 1;
                    const max = trait.maxValue ?? 5;
                    const normalizedDiff = Math.abs(numericAnswer - Number(breedValue)) / ((max - min) || 1);
                    totalScore += (1 - normalizedDiff) * weight;
                    totalWeight += weight;
                } else {
                    const matchScore = String(answer).toLowerCase() === String(breedValue).toLowerCase() ? 1 : 0;
                    totalScore += matchScore * weight;
                    totalWeight += weight;
                }
            }

            const finalScore = totalWeight > 0 ? totalScore / totalWeight : 0;
            return {
                ...breed,
                score: Number(finalScore.toFixed(6)),
            };
        });

        const recommendations = scored
            .sort((a, b) => b.score - a.score || (a.rank2020 ?? 9999) - (b.rank2020 ?? 9999))
            .slice(0, topN);

        return res.json({
            mode: 'rule_based_fallback',
            recommendations,
            totalCandidates: scored.length,
        });
    } catch (error) {
        return res.status(500).json({ error: error.message });
    }
});

app.get(/.*/, (_req, res) => {
    res.sendFile(path.join(rootDir, 'index.html'));
});

app.listen(port, () => {
    console.log(`Dr Nala breed recommender running at http://localhost:${port}`);
});

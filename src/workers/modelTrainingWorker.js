import 'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js';
import { workerActions, workerEventTypes } from '../events/constants.js';

let loadedModel = null;
let catalog = {
    breeds: [],
    traits: [],
    vectorSchema: null,
};

function applyFeatureWeights(vector = [], featureWeights = []) {
    return vector.map((value, index) => value * Number(featureWeights[index] || 1));
}

function getActiveFeatureWeights(vectorSize) {
    const raw = catalog.vectorSchema?.featureWeights;
    if (!Array.isArray(raw) || !raw.length) {
        return Array(vectorSize).fill(1);
    }
    if (raw.length === vectorSize) {
        return raw.map((value) => Number(value || 1));
    }
    return Array(vectorSize).fill(1);
}

function decodeBase64ToArrayBuffer(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
}

async function loadModel({ model, catalog: nextCatalog }) {
    catalog = nextCatalog || catalog;

    if (model?.vectorSchema && catalog.vectorSchema) {
        catalog = {
            ...catalog,
            vectorSchema: {
                ...catalog.vectorSchema,
                ...model.vectorSchema,
                vectorSize: Number(catalog.vectorSchema.vectorSize || model.vectorSchema.vectorSize || 0),
            },
        };
    }

    if (!model?.modelTopology || !model?.weightSpecs || !model?.weightDataBase64) {
        loadedModel = null;
        postMessage({
            type: workerEventTypes.modelReady,
            message: 'rule-based fallback (no persisted TF model weights found)',
        });
        return;
    }

    try {
        const modelArtifacts = {
            modelTopology: model.modelTopology,
            format: 'layers-model',
            generatedBy: 'dr-nala-breed-recommendation',
            convertedBy: null,
            weightSpecs: model.weightSpecs,
            weightData: decodeBase64ToArrayBuffer(model.weightDataBase64),
        };

        const ioHandler = tf.io.fromMemory(modelArtifacts);
        loadedModel = await tf.loadLayersModel(ioHandler);
        postMessage({
            type: workerEventTypes.modelReady,
            message: `tfjs model loaded (version ${model.version})`,
        });
    } catch (error) {
        loadedModel = null;
        postMessage({
            type: workerEventTypes.modelError,
            message: `Failed to load model artifacts: ${error.message}`,
        });
    }
}

function buildUserVector(answers) {
    const size = Number(catalog.vectorSchema?.vectorSize || 0);
    const vector = Array(size).fill(0);
    if (!size) return vector;

    const ordinalTraits = catalog.traits.filter((trait) => trait.valueType === 'ordinal');
    const categoricalTraits = catalog.traits.filter((trait) => trait.valueType === 'categorical');
    const offsetByTraitCode = new Map();

    let cursor = ordinalTraits.length;
    for (const trait of categoricalTraits) {
        const optionMap = new Map();
        for (const option of trait.options || []) {
            optionMap.set(option.value, cursor);
            cursor += 1;
        }
        offsetByTraitCode.set(trait.traitCode, optionMap);
    }

    ordinalTraits.forEach((trait, index) => {
        const raw = answers?.[trait.traitCode];
        if (raw === undefined || raw === null || raw === '') return;
        const value = Number(raw);
        if (!Number.isFinite(value)) return;
        const min = trait.minValue ?? 1;
        const max = trait.maxValue ?? 5;
        vector[index] = (value - min) / ((max - min) || 1);
    });

    categoricalTraits.forEach((trait) => {
        const selected = answers?.[trait.traitCode];
        if (!selected) return;
        const optionIndex = offsetByTraitCode.get(trait.traitCode)?.get(selected);
        if (typeof optionIndex === 'number') vector[optionIndex] = 1;
    });

    return vector;
}

function recommendWithHeuristic(answers, topN) {
    const traits = catalog.traits || [];
    const scored = (catalog.breeds || []).map((breed) => {
        let totalScore = 0;
        let weight = 0;

        for (const trait of traits) {
            const answer = answers?.[trait.traitCode];
            const breedValue = breed.traits?.[trait.traitCode];
            if (answer === undefined || answer === null || answer === '') continue;
            if (breedValue === undefined || breedValue === null) continue;

            if (trait.valueType === 'ordinal') {
                const answerNum = Number(answer);
                if (!Number.isFinite(answerNum)) continue;
                const min = trait.minValue ?? 1;
                const max = trait.maxValue ?? 5;
                const diff = Math.abs(answerNum - Number(breedValue)) / ((max - min) || 1);
                totalScore += 1 - diff;
                weight += 1;
            } else {
                totalScore += String(answer).toLowerCase() === String(breedValue).toLowerCase() ? 1 : 0;
                weight += 1;
            }
        }

        return {
            ...breed,
            score: weight > 0 ? totalScore / weight : 0,
        };
    });

    return scored
        .sort((a, b) => b.score - a.score || (a.rank2020 ?? 9999) - (b.rank2020 ?? 9999))
        .slice(0, topN);
}

function recommend({ answers = {}, topN = 12 }) {
    if (!catalog.breeds?.length) {
        postMessage({
            type: workerEventTypes.recommendationReady,
            mode: 'none',
            recommendations: [],
        });
        return;
    }

    if (!loadedModel) {
        postMessage({
            type: workerEventTypes.recommendationReady,
            mode: 'rule_based',
            recommendations: recommendWithHeuristic(answers, topN),
        });
        return;
    }

    const userVector = buildUserVector(answers);
    const featureWeights = getActiveFeatureWeights(userVector.length);
    const weightedUserVector = applyFeatureWeights(userVector, featureWeights);
    const candidateVectors = catalog.breeds.map((breed) => {
        const weightedBreedVector = applyFeatureWeights(breed.vector || [], featureWeights);
        return [...weightedUserVector, ...weightedBreedVector];
    });
    const inputTensor = tf.tensor2d(candidateVectors);
    const predictions = loadedModel.predict(inputTensor);
    const scores = predictions.dataSync();

    inputTensor.dispose();
    predictions.dispose();

    const ranked = catalog.breeds
        .map((breed, index) => ({
            ...breed,
            score: scores[index] || 0,
        }))
        .sort((a, b) => b.score - a.score)
        .slice(0, topN);

    postMessage({
        type: workerEventTypes.recommendationReady,
        mode: 'ml_model',
        recommendations: ranked,
    });
}

const handlers = {
    [workerActions.loadModel]: loadModel,
    [workerActions.recommend]: recommend,
};

self.onmessage = (event) => {
    const { action, ...payload } = event.data || {};
    const handler = handlers[action];
    if (!handler) return;
    handler(payload);
};

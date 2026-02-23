import { ApiService } from './service/ApiService.js';
import { ModelSyncService } from './service/ModelSyncService.js';
import { workerEventTypes } from './events/constants.js';

const questionnaireFields = document.querySelector('#questionnaireFields');
const breedList = document.querySelector('#breedList');
const recommendationsSection = document.querySelector('#recommendationsSection');
const runRecommendationBtn = document.querySelector('#runRecommendationBtn');
const trainModelBtn = document.querySelector('#trainModelBtn');
const modelStatus = document.querySelector('#modelStatus');
const errorBanner = document.querySelector('#errorBanner');

const worker = new Worker('/src/workers/modelTrainingWorker.js', { type: 'module' });
const apiService = new ApiService();
const modelSyncService = new ModelSyncService(worker);

const state = {
    questionnaire: null,
    answers: {},
    breeds: [],
    traits: [],
    hasRequestedRecommendations: false,
};

function showError(message) {
    errorBanner.textContent = message;
    errorBanner.classList.remove('d-none');
}

function clearError() {
    errorBanner.textContent = '';
    errorBanner.classList.add('d-none');
}

function setModelStatus(text) {
    modelStatus.textContent = `Model status: ${text}`;
}

function sanitize(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => {
        const map = {
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            '\'': '&#39;',
        };
        return map[char];
    });
}

function renderBreedCards(breeds) {
    if (!breeds.length) {
        breedList.innerHTML = '<p class="text-muted">No recommendations found yet.</p>';
        return;
    }

    const html = breeds.map((breed) => `
        <div class="col-md-4">
            <div class="card product-card h-100">
                <img src="${sanitize(breed.imageUrl || '')}" class="card-img-top breed-image" alt="${sanitize(breed.name)}">
                <div class="card-body">
                    <h5 class="card-title">${sanitize(breed.name)}</h5>
                    <h6 class="card-subtitle mb-2 text-muted">AKC Rank 2020: ${sanitize(breed.rank2020 ?? 'N/A')}</h6>
                    <p class="card-text">
                        <strong>Compatibility:</strong> ${sanitize(Number(breed.score || 0).toFixed(3))}<br>
                        <strong>Energy:</strong> ${sanitize(breed.traits?.energy_level ?? 'N/A')} / 5<br>
                        <strong>Trainability:</strong> ${sanitize(breed.traits?.trainability_level ?? 'N/A')} / 5<br>
                        <strong>Coat:</strong> ${sanitize(breed.traits?.coat_type ?? 'N/A')} (${sanitize(breed.traits?.coat_length ?? 'N/A')})
                    </p>
                    <a href="${sanitize(breed.akcUrl || '#')}" target="_blank" class="btn btn-primary ${breed.akcUrl ? '' : 'disabled'}">View Breed</a>
                </div>
            </div>
        </div>
    `).join('');

    breedList.innerHTML = html;
}

function renderQuestionnaire(questionnaire) {
    state.questionnaire = questionnaire;
    const html = questionnaire.questions.map((question) => {
        const code = question.trait.traitCode;
        const description = question.trait.description || '';

        if (question.responseType === 'likert') {
            return `
                <div class="col-lg-4 col-md-6">
                    <label class="form-label fw-semibold" for="question-${code}">${sanitize(question.prompt)}</label>
                    <input
                        id="question-${code}"
                        class="form-range questionnaire-input"
                        type="range"
                        min="${sanitize(question.trait.minValue ?? 1)}"
                        max="${sanitize(question.trait.maxValue ?? 5)}"
                        value="3"
                        data-trait-code="${sanitize(code)}"
                        data-response-type="likert"
                    >
                    <div class="small d-flex justify-content-between">
                        <span>${sanitize(question.trait.lowLabel || 'Low')}</span>
                        <span id="value-${code}">3</span>
                        <span>${sanitize(question.trait.highLabel || 'High')}</span>
                    </div>
                    <div class="form-text">${sanitize(description)}</div>
                </div>
            `;
        }

        const optionsHtml = question.options.map((option) => `
            <option value="${sanitize(option.value)}">${sanitize(option.value)}</option>
        `).join('');

        return `
            <div class="col-lg-4 col-md-6">
                <label class="form-label fw-semibold" for="question-${code}">${sanitize(question.prompt)}</label>
                <select
                    id="question-${code}"
                    class="form-select questionnaire-input"
                    data-trait-code="${sanitize(code)}"
                    data-response-type="single_select"
                >
                    <option value="">-- Select an option --</option>
                    ${optionsHtml}
                </select>
                <div class="form-text">${sanitize(description)}</div>
            </div>
        `;
    }).join('');

    questionnaireFields.innerHTML = html;

    questionnaire.questions.forEach((question) => {
        if (question.responseType === 'likert') {
            state.answers[question.trait.traitCode] = 3;
        }
    });

    document.querySelectorAll('.questionnaire-input').forEach((input) => {
        input.addEventListener('input', (event) => {
            const traitCode = event.target.dataset.traitCode;
            const responseType = event.target.dataset.responseType;
            if (responseType === 'likert') {
                const numericValue = Number(event.target.value);
                state.answers[traitCode] = numericValue;
                const valueElement = document.querySelector(`#value-${traitCode}`);
                if (valueElement) valueElement.textContent = String(numericValue);
                return;
            }

            state.answers[traitCode] = event.target.value;
        });
    });
}

async function loadInitialContext() {
    clearError();
    setModelStatus('loading questionnaire and breeds...');

    const [questionnaire, breedPayload] = await Promise.all([
        apiService.getQuestionnaire(),
        apiService.getBreeds({ limit: 24 }),
    ]);

    state.traits = breedPayload.traits || [];
    state.breeds = breedPayload.breeds || [];

    renderQuestionnaire(questionnaire);
    setModelStatus('questionnaire ready');
}

async function syncModelArtifacts() {
    clearError();
    setModelStatus('syncing model artifacts...');
    trainModelBtn.disabled = true;

    try {
        const [vectorizedBreeds, modelPayload] = await Promise.all([
            apiService.getBreeds({ limit: 195, includeVectors: true }),
            apiService.getLatestModel().catch(() => null),
        ]);
        modelSyncService.sync({ model: modelPayload, catalog: vectorizedBreeds });
    } catch (error) {
        showError(error.message);
        setModelStatus('failed to sync artifacts');
    } finally {
        trainModelBtn.disabled = false;
    }
}

async function trainModelAndSync() {
    clearError();
    setModelStatus('training model...');
    trainModelBtn.disabled = true;
    trainModelBtn.innerHTML = '<span class="spinner-border spinner-border-sm" role="status" aria-hidden="true"></span> Training...';

    try {
        await apiService.trainModel();
        setModelStatus('training complete, syncing artifacts...');
        await syncModelArtifacts();
    } catch (error) {
        showError(error.message);
        setModelStatus('training failed');
    } finally {
        trainModelBtn.disabled = false;
        trainModelBtn.innerHTML = '<i class="bi bi-cpu"></i> Train Model';
    }
}

worker.onmessage = (event) => {
    const payload = event.data || {};
    if (payload.type === workerEventTypes.modelReady) {
        setModelStatus(payload.message || 'ready');
        return;
    }

    if (payload.type === workerEventTypes.modelError) {
        showError(payload.message || 'Model load failed');
        setModelStatus('error');
        return;
    }

    if (payload.type === workerEventTypes.recommendationReady) {
        renderBreedCards(payload.recommendations || []);
        setModelStatus(payload.mode === 'ml_model' ? 'ML model used' : 'rule-based fallback used');
    }
};

runRecommendationBtn.addEventListener('click', () => {
    clearError();
    const answeredCount = Object.values(state.answers).filter((value) => value !== '' && value !== null && value !== undefined).length;
    if (answeredCount < 3) {
        showError('Please answer at least 3 questions to get useful recommendations.');
        return;
    }

    if (!state.hasRequestedRecommendations) {
        state.hasRequestedRecommendations = true;
        recommendationsSection.classList.remove('d-none');
    }

    modelSyncService.recommend({
        answers: state.answers,
        topN: 12,
    });
});

trainModelBtn.addEventListener('click', async () => {
    await trainModelAndSync();
});

await loadInitialContext();
await syncModelArtifacts();
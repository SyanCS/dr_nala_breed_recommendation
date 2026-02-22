export class ApiService {
    async getQuestionnaire() {
        return this.#request('/api/questionnaire');
    }

    async getBreeds({ limit = 24, includeVectors = false } = {}) {
        const query = new URLSearchParams({
            limit: String(limit),
            includeVectors: String(includeVectors),
        });
        return this.#request(`/api/breeds?${query.toString()}`);
    }

    async getLatestModel() {
        return this.#request('/api/model/latest');
    }

    async trainModel() {
        return this.#request('/api/model/train', {
            method: 'POST',
        });
    }

    async getRecommendations({ answers, topN = 12, weights } = {}) {
        return this.#request('/api/recommendations', {
            method: 'POST',
            body: JSON.stringify({ answers, topN, weights }),
        });
    }

    async #request(url, options = {}) {
        const response = await fetch(url, {
            headers: {
                'Content-Type': 'application/json',
                ...(options.headers || {}),
            },
            ...options,
        });

        if (!response.ok) {
            let message = `Request failed: ${response.status}`;
            try {
                const payload = await response.json();
                message = payload.error || message;
            } catch {
                // Keep default message when response body is not JSON.
            }
            throw new Error(message);
        }

        return response.json();
    }
}

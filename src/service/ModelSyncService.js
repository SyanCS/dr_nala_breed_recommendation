import { workerActions } from '../events/constants.js';

export class ModelSyncService {
    #worker;

    constructor(worker) {
        this.#worker = worker;
    }

    sync({ model, catalog }) {
        this.#worker.postMessage({
            action: workerActions.loadModel,
            model,
            catalog,
        });
    }

    recommend({ answers, topN = 12 }) {
        this.#worker.postMessage({
            action: workerActions.recommend,
            answers,
            topN,
        });
    }
}

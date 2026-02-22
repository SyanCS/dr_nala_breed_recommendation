export const workerActions = {
    loadModel: 'load:model',
    recommend: 'recommend',
};

export const workerEventTypes = {
    modelReady: 'model:ready',
    modelError: 'model:error',
    recommendationReady: 'recommend:ready',
};

// Backward-compatible alias for any legacy imports.
export const workerEvents = {
    ...workerActions,
    ...workerEventTypes,
    trainModel: workerActions.loadModel,
    trainingComplete: workerEventTypes.modelReady,
    progressUpdate: 'progress:update',
    trainingLog: 'training:log',
    tfVisData: 'tfvis:data',
    tfVisLogs: 'tfvis:logs',
};
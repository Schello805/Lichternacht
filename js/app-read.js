export async function fetchAppRead(url, options = {}) {
    if (options.method && !['GET', 'HEAD'].includes(options.method.toUpperCase())) throw new TypeError('Nur lesende Anfragen dürfen automatisch wiederholt werden.');
    let response;
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...options, signal: AbortSignal.timeout(7000) });
            if (![502, 503, 504].includes(response.status) || attempt === 1) return response;
        } catch (error) {
            if (attempt === 1 || globalThis.navigator?.onLine === false) throw error;
        }
        if (globalThis.navigator?.onLine === false) return response;
        await new Promise(resolve => setTimeout(resolve, 400));
    }
    return response;
}

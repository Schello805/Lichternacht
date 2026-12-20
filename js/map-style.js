const shieldLayers = new Set(['highway-shield-non-us', 'highway-shield-us-interstate', 'road_shield_us']);

export function normalizeMapStyle(style) {
    if (!Array.isArray(style?.layers)) return style;
    const numericReferences = value => {
        if (!Array.isArray(value)) return value;
        if (['<', '<=', '>', '>='].includes(value[0]) && Array.isArray(value[1]) && value[1][0] === 'get' && value[1][1] === 'ref_length') {
            return [value[0], ['to-number', ['coalesce', value[1], 7], 7], ...value.slice(2)];
        }
        return value.map(numericReferences);
    };
    return { ...style, layers: style.layers.map(layer => shieldLayers.has(layer.id) && layer.filter ? { ...layer, filter: numericReferences(layer.filter) } : layer) };
}

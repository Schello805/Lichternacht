export async function compressImpressionCanvas(source) {
    const limit = 2 * 1024 * 1024;
    for (const type of ['image/webp', 'image/jpeg']) {
        const canvas = document.createElement('canvas');
        canvas.width = source.width;
        canvas.height = source.height;
        const context = canvas.getContext('2d');
        if (type === 'image/jpeg') {
            context.fillStyle = '#fff';
            context.fillRect(0, 0, canvas.width, canvas.height);
        }
        context.drawImage(source, 0, 0);
        for (let attempt = 0; attempt < 4; attempt++) {
            const blob = await new Promise(resolve => canvas.toBlob(resolve, type, Math.max(0.5, 0.82 - attempt * 0.12)));
            if (!blob || blob.type !== type) break;
            if (blob.size > 0 && blob.size <= limit) return blob;
            if (attempt === 2) {
                const smaller = document.createElement('canvas');
                smaller.width = Math.max(1, Math.round(canvas.width * 0.7));
                smaller.height = Math.max(1, Math.round(canvas.height * 0.7));
                smaller.getContext('2d').drawImage(canvas, 0, 0, smaller.width, smaller.height);
                canvas.width = smaller.width;
                canvas.height = smaller.height;
                context.drawImage(smaller, 0, 0);
            }
        }
    }
    throw new Error('Das Bild konnte nicht als kompaktes WebP oder JPEG erstellt werden. Bitte eine andere Bilddatei versuchen.');
}

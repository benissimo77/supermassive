import { ImageLabel } from './QuestionTypes';

// Matching (and ordering) question items, as used by the host (Ordering/ImageOrdering), the player
// (PlayerMatching) and QuestionFactory. Each side is a list of { text?, image? } - text, image or both.
export interface MatchingItems {
    left: ImageLabel[];     // shuffled order, as the server sends it
    right: ImageLabel[];    // original order = the order of the answer and of every player's answer
    square: boolean;        // an image on either side -> square buttons/dropzones, else rectangular text ones
}

// Reads leftItemsShuffled/leftItems + rightItems, falling back to the legacy pairs/itemImages model
export function getMatchingItems(q: any): MatchingItems {
    let left = q.leftItemsShuffled || q.leftItems;
    let right = q.rightItems;
    if (!Array.isArray(left) || !Array.isArray(right)) {
        const pairs = q.pairsShuffled || q.pairs || [];
        left = pairs.map((p: any, i: number) => ({ text: p.left, image: (q.itemImages && q.itemImages[i]) || undefined }));
        right = pairs.map((p: any) => ({ text: p.right }));
    }
    left = (left || []).map(cleanItem);
    right = (right || []).map(cleanItem);
    const square = [...left, ...right].some((item: ImageLabel) => !!item.image);
    return { left, right, square };
}

// Ordering questions in the same shape: the items (shuffled) on the left, and on the right one empty
// slot per position, with the optional start/end labels on the first and last. Item images are stored
// by original (pre-shuffle) position in itemImages.
export function getOrderingItems(q: any): MatchingItems {
    const items: string[] = q.itemsShuffled || [];
    const left = items.map((text) => {
        const originalIndex = q.items?.indexOf(text) ?? -1;
        return cleanItem({ text, image: originalIndex >= 0 && q.itemImages ? q.itemImages[originalIndex] : '' });
    });
    const right: ImageLabel[] = left.map(() => ({ text: '' }));
    if (q.extra && right.length) {
        right[0].text = q.extra.startLabel || '';
        right[right.length - 1].text = q.extra.endLabel || '';
    }
    return { left, right, square: left.some((item) => !!item.image) };
}

// The identity of a left item - what players submit and what question.answer holds (see
// server.quiz.js prepareMutatedQuestion). Text when there is any, otherwise the image URL.
export function itemKey(item: ImageLabel): string {
    return item.text || item.image || '';
}

// Normalise one item: trimmed text, image as a plain URL string (guards against malformed data
// where the image was saved as an object)
function cleanItem(item: any): ImageLabel {
    let image: any = item?.image;
    if (image && typeof image === 'object') {
        image = image.url || image.src || image.href || '';
    }
    return {
        text: typeof item?.text === 'string' ? item.text.trim() : '',
        image: typeof image === 'string' ? image.trim() : ''
    };
}

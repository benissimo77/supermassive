// Button styles - the look of every StyledButton, in one place. Call sites name a style ('primary',
// 'dropzone', ...) instead of passing colours, so a new look is a new entry here.
//
// A button is drawn as layers, bottom to top:
//   background  -> image (optional) -> text panel (only with image + text) -> border -> text (optional)
//
// States: normal, hover (pointer over / dragged over) and highlight (e.g. the correct answer) - each just
// swaps the layer colours, highlight winning over hover.
//
// background and border can each be either
//   - drawn in code: a colour (rounded corners, solid or dashed border) - pixel-consistent at any size
//   - a texture (PNG) - for artwork that's easy in Photoshop and hard in code (gradients, emboss...):
//       mode 'scale'     - stretched to the button size; a background is also clipped to the rounded shape
//       mode 'nineslice' - corners kept at a fixed size (artwork with lit edges or bevels); `slice` = corner px
// All lengths are in the button's own (unscaled) pixels.

export interface CodeFill { color: number; alpha?: number }
export interface TextureFill { texture: string; mode?: 'scale' | 'nineslice'; slice?: number }
export interface CodeBorder { color: number; width: number; dash?: [number, number]; alpha?: number }
export interface TextureBorder { texture: string; mode?: 'scale' | 'nineslice'; slice?: number }

export interface ButtonStyle {
    radius: number;                                   // corner radius
    background: CodeFill | TextureFill | null;
    border: CodeBorder | TextureBorder | null;
    hover?: { background?: number; border?: number }; // colours (tints, for textures) while hovered
    highlight?: { background?: number; border?: number; glow?: number }; // e.g. the correct answer (setHighlight)
    imageInset?: number;                              // gap from the button edge to an image (default: border width)
    text?: any;                                       // text style overrides
    pointerFeedback?: boolean;                        // hover/press/click-sound on pointer (default true)
}

export const BUTTON_STYLES: Record<string, ButtonStyle> = {
    // The standard blue button with a gold border (same colours as simplebutton.png / -hover.png)
    primary: {
        radius: 20,
        background: { color: 0x071C88 },
        border: { color: 0xFDC689, width: 6 },
        hover: { background: 0x4F5CA2, border: 0xDAD491 },
        highlight: { border: 0x3CF06E, glow: 0x3CF06E },
    },

    // Drag target: dashed outline, no fill. Highlighted by the drag code (setHover), not by the pointer.
    dropzone: {
        radius: 20,
        background: null,
        border: { color: 0x8080C0, width: 4, dash: [18, 10] },
        hover: { border: 0x00FF00 },
        imageInset: 8,
        pointerFeedback: false,
    },
};

export function isTextureFill(fill: CodeFill | TextureFill): fill is TextureFill {
    return (fill as TextureFill).texture !== undefined;
}

export function isTextureBorder(border: CodeBorder | TextureBorder): border is TextureBorder {
    return (border as TextureBorder).texture !== undefined;
}

/**
 * Macromodèles ngspice d'un amplificateur (une moitié de boîtier double).
 * Entrées +, − et sortie. Les alimentations restent les tensions vp / vn du symbole.
 * Pôle dominant : produit gain × bande = GBW, limitation de slew par tanh sur le courant d'entrée.
 */

/** Valeurs typiques des fiches constructeur (un canal). */
export const OPAMP_SPICE_MODELS = {
    NE5532: {
        aol: 1e5,
        gbwHz: 10e6,
        slewVperS: 9e6,
        vosV: 0.5e-3,
        rinOhm: 300e3,
        routOhm: 0.3,
    },
    OPA2134: {
        aol: 1e6,
        gbwHz: 8e6,
        slewVperS: 20e6,
        vosV: 0.5e-3,
        rinOhm: 1e9,
        routOhm: 1,
    },
};

export function matchOpampSpiceModel(value) {
    const key = String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (key.includes("OPA2134")) return "OPA2134";
    if (key.includes("NE5532") || key.includes("NE5534")) return "NE5532";
    return null;
}

function railToken(volts) {
    const v = Math.round(Number(volts) * 1000) / 1000;
    const sign = v < 0 ? "n" : "p";
    return sign + String(Math.abs(v)).replace(".", "d");
}

export function opampSubcktName(modelName, vp, vn) {
    return `${modelName}_${railToken(vp)}_${railToken(vn)}`;
}

function spiceSci(n) {
    return Number(n).toExponential(6).replace("e+", "e");
}

/**
 * Sous-circuit ngspice pour une paire d'alimentations.
 * @param {string} modelName
 * @param {number} vp
 * @param {number} vn
 */
export function opampSubcktDeck(modelName, vp, vn) {
    const spec = OPAMP_SPICE_MODELS[modelName];
    if (!spec) return "";
    const cPole = 1e-9;
    const scale = spec.slewVperS / (2 * Math.PI * spec.gbwHz);
    const iss = spec.slewVperS * cPole;
    const gm = iss / scale;
    const rPole = spec.aol / gm;
    const half = Math.max(1e-3, (vp - vn) / 2);
    const mid = (vp + vn) / 2;
    const name = opampSubcktName(modelName, vp, vn);
    return [
        `* ${modelName} : Aol=${spiceSci(spec.aol)} GBW=${spiceSci(spec.gbwHz)} Hz SR=${spiceSci(spec.slewVperS)} V/s`,
        `.subckt ${name} inp inn out`,
        `Vos innos inn DC ${spiceSci(spec.vosV)}`,
        `Rin inp innos ${spiceSci(spec.rinOhm)}`,
        `Bgm 0 nint I={${spiceSci(iss)}*tanh((v(inp)-v(innos))/${spiceSci(scale)})}`,
        `Rpole nint 0 ${spiceSci(rPole)}`,
        `Cpole nint 0 ${spiceSci(cPole)}`,
        `Bsat nbuf 0 V={${spiceSci(mid)}+${spiceSci(half)}*tanh(v(nint)/${spiceSci(half)})}`,
        `Rout nbuf out ${spiceSci(spec.routOhm)}`,
        `.ends ${name}`,
    ].join("\n");
}

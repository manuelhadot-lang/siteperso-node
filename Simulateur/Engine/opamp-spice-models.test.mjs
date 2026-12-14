/**
 * NE5532 / OPA2134 : sous-circuit dans la netlist, et gain non-inverseur sous ngspice.
 * node Simulateur/Engine/opamp-spice-models.test.mjs
 */
import { execFileSync } from "child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { buildNetlistFromGraphicalState } from "./schematic-to-spice.mjs";
import { opampSubcktDeck, opampSubcktName } from "./opamp-spice-models.mjs";

function assert(cond, msg) {
    if (!cond) throw new Error(msg);
}

function wire(fromKey, toKey) {
    return { solid: true, fromKey, toKey, points: [] };
}

function nonInverting(model) {
    return {
        components: [
            { id: "E1", type: "vsource", x: 0, y: 0, value: "1", orient: 0 },
            { id: "R1", type: "resistor", x: 200, y: -40, value: "10k", orient: 0 },
            { id: "R2", type: "resistor", x: 200, y: 40, value: "10k", orient: 0 },
            { id: "AOP1", type: "opamp", x: 300, y: 0, value: model, vp: 15, vn: -15, orient: 0 },
            { id: "V1", type: "voltmeter", x: 500, y: 0, value: "", orient: 0 },
            { id: "GND1", type: "ground", x: 200, y: 120, orient: 0 },
        ],
        wires: [
            wire("E1#0", "AOP1#0"),
            wire("E1#1", "GND1#0"),
            wire("AOP1#1", "R2#0"),
            wire("R2#1", "GND1#0"),
            wire("AOP1#2", "R1#0"),
            wire("R1#1", "AOP1#1"),
            wire("AOP1#2", "V1#0"),
            wire("V1#1", "GND1#0"),
        ],
    };
}

for (const model of ["NE5532", "OPA2134"]) {
    const built = buildNetlistFromGraphicalState(nonInverting(model));
    const name = opampSubcktName(model, 15, -15);
    assert(built.netlist.includes(`.subckt ${name}`), `${model}: sous-circuit absent`);
    assert(built.netlist.includes(`X_AOP1`), `${model}: instance X absente`);
    assert(!/BAOP_AOP1/.test(built.netlist), `${model}: ne doit pas rester en source B idéale`);
    const deck = opampSubcktDeck(model, 15, -15);
    assert(deck.includes(".ends"), `${model}: .ends manquant`);
}

const ua = buildNetlistFromGraphicalState(nonInverting("uA741"));
assert(/BAOP_AOP1/.test(ua.netlist) && /tanh\(/.test(ua.netlist), "uA741 reste le modèle comportemental");

const ngspice = join(import.meta.dirname, "..", "bin", "ngspice_con.exe");
const tmp = mkdtempSync(join(tmpdir(), "opamp-model-"));
try {
    for (const model of ["NE5532", "OPA2134"]) {
        const name = opampSubcktName(model, 15, -15);
        const cir = [
            `* ${model} gain 2`,
            opampSubcktDeck(model, 15, -15),
            "Vin in 0 DC 1",
            `X1 in mid out ${name}`,
            "Rf out mid 10k",
            "Rg mid 0 10k",
            ".op",
            ".control",
            "op",
            "print v(out)",
            "quit",
            ".endc",
            ".end",
            "",
        ].join("\n");
        const dir = join(tmp, model);
        mkdirSync(dir);
        writeFileSync(join(dir, "circuit.cir"), cir);
        execFileSync(ngspice, ["-b", "-o", "ng.log", "circuit.cir"], { cwd: dir, stdio: "pipe" });
        const log = readFileSync(join(dir, "ng.log"), "utf8");
        const m = log.match(/v\(out\)\s*=\s*([-\d.eE+]+)/);
        const vout = m ? Number(m[1]) : NaN;
        if (!(vout > 1.7 && vout < 2.3)) {
            throw new Error(`${model}: sortie ${vout} V, attendu environ 2 V\n${log.slice(-800)}`);
        }
        console.log(`${model} : ${vout.toFixed(3)} V`);
    }
} finally {
    rmSync(tmp, { recursive: true, force: true });
}

console.log("opamp-spice-models.test.mjs : OK");

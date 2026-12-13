"use strict";
const crypto = require("crypto");
const {
    getArduinoCliStatus,
    compileArduinoSketch,
    listArduinoBoards,
    uploadArduinoSketch,
    resolveUserLibraryRoots,
    resolveUserLibraryPaths,
    searchArduinoLibraries,
    listInstalledArduinoLibraries,
    installArduinoLibrary,
    uninstallArduinoLibrary,
    updateArduinoLibraryIndex,
    DEFAULT_FQBN,
} = require("./arduino-api.cjs");
const { startCompileJob, getCompileJob } = require("./arduino-compile-jobs.cjs");

function safeEqualText(a, b) {
    const hash = (s) => crypto.createHash("sha256").update(String(s), "utf8").digest();
    return crypto.timingSafeEqual(hash(a), hash(b));
}

function professorAuthorized(req) {
    const user = process.env.ADMIN_USER;
    const pass = process.env.ADMIN_PASS;
    if (!user || !pass) return false;
    const auth = req.headers.authorization || "";
    if (!auth.startsWith("Basic ")) return false;
    try {
        const decoded = Buffer.from(auth.slice(6).trim(), "base64").toString("utf8");
        const idx = decoded.indexOf(":");
        if (idx < 0) return false;
        return safeEqualText(decoded.slice(0, idx), user) && safeEqualText(decoded.slice(idx + 1), pass);
    } catch {
        return false;
    }
}

const libraryHits = new Map();

function allowLibraryAction(req, bucket, max, windowMs) {
    const now = Date.now();
    const key = `${bucket}|${req.ip || "local"}`;
    const hits = (libraryHits.get(key) || []).filter((t) => now - t < windowMs);
    if (hits.length >= max) {
        libraryHits.set(key, hits);
        return false;
    }
    hits.push(now);
    libraryHits.set(key, hits);
    return true;
}

const LIBRARY_NAME = /^[A-Za-z0-9][A-Za-z0-9 _+.:-]{0,80}$/;

/**
 * Monte les routes REST Arduino sur une app Express.
 * @param {import("express").Express} app
 */
function mountArduinoRoutes(app) {
    app.get("/api/arduino/status", async (_req, res) => {
        try {
            const status = await getArduinoCliStatus();
            res.json({ ok: true, ...status });
        } catch (err) {
            res.status(500).json({
                ok: false,
                errors: [err?.message || String(err)],
            });
        }
    });

    app.get("/api/arduino/libraries", async (_req, res) => {
        try {
            const result = await listInstalledArduinoLibraries();
            res.json({
                ok: result.ok,
                roots: resolveUserLibraryRoots(),
                libraries: result.libraries,
                log: result.log || "",
                errors: result.errors || [],
            });
        } catch (err) {
            res.status(500).json({ ok: false, errors: [err?.message || String(err)] });
        }
    });

    app.get("/api/arduino/lib/search", async (req, res) => {
        const q = req.query?.q || req.query?.query || "";
        try {
            const result = await searchArduinoLibraries(q);
            if (!result.ok) {
                return res.status(400).json(result);
            }
            res.json(result);
        } catch (err) {
            res.status(500).json({ ok: false, libraries: [], errors: [err?.message || String(err)] });
        }
    });

    app.post("/api/arduino/lib/install", async (req, res) => {
        const name = String(req.body?.name || req.body?.library || "").trim();
        if (!LIBRARY_NAME.test(name)) {
            return res.status(400).json({ ok: false, errors: ["Nom de bibliothèque refusé."] });
        }
        if (!allowLibraryAction(req, "lib-install", 8, 60 * 60 * 1000)) {
            return res.status(429).json({ ok: false, errors: ["Trop d'installations. Réessayez plus tard."] });
        }
        try {
            const result = await installArduinoLibrary(name);
            if (!result.ok) {
                return res.status(400).json(result);
            }
            res.json(result);
        } catch (err) {
            res.status(500).json({ ok: false, errors: [err?.message || String(err)] });
        }
    });

    app.post("/api/arduino/lib/uninstall", async (req, res) => {
        if (!professorAuthorized(req)) {
            res.setHeader("WWW-Authenticate", 'Basic realm="Zone Prof"');
            return res.status(401).json({ ok: false, errors: ["Désinstallation réservée au professeur."] });
        }
        const name = String(req.body?.name || req.body?.library || "").trim();
        if (!LIBRARY_NAME.test(name)) {
            return res.status(400).json({ ok: false, errors: ["Nom de bibliothèque refusé."] });
        }
        try {
            const result = await uninstallArduinoLibrary(name);
            if (!result.ok) {
                return res.status(400).json(result);
            }
            res.json(result);
        } catch (err) {
            res.status(500).json({ ok: false, errors: [err?.message || String(err)] });
        }
    });

    app.post("/api/arduino/lib/update-index", async (req, res) => {
        if (!allowLibraryAction(req, "lib-index", 2, 10 * 60 * 1000)) {
            return res.status(429).json({ ok: false, errors: ["Index déjà mis à jour récemment."] });
        }
        try {
            const result = await updateArduinoLibraryIndex();
            if (!result.ok) {
                return res.status(400).json(result);
            }
            res.json(result);
        } catch (err) {
            res.status(500).json({ ok: false, errors: [err?.message || String(err)] });
        }
    });

    app.post("/api/arduino/compile", async (req, res) => {
        if (!allowLibraryAction(req, "compile", 12, 10 * 60 * 1000)) {
            return res.status(429).json({ ok: false, errors: ["Trop de compilations. Réessayez plus tard."] });
        }
        const sketch = req.body?.sketch;
        const sketchName = req.body?.sketchName || req.body?.label || "sketch";
        const fqbn = req.body?.fqbn || DEFAULT_FQBN;
        try {
            const jobId = startCompileJob({ sketch, sketchName, fqbn });
            res.json({ ok: true, pending: true, jobId, fqbn });
        } catch (err) {
            res.status(500).json({
                ok: false,
                errors: [err?.message || String(err)],
                log: "",
            });
        }
    });

    app.get("/api/arduino/compile/:jobId", async (req, res) => {
        const job = getCompileJob(req.params.jobId);
        if (!job) {
            return res.status(404).json({
                ok: false,
                pending: false,
                errors: ["Compilation introuvable ou expirée. Relancez la compilation."],
            });
        }
        if (job.status === "pending") {
            return res.json({ ok: true, pending: true, jobId: req.params.jobId, fqbn: job.fqbn });
        }
        const result = job.result || { ok: false, errors: ["Résultat de compilation indisponible."] };
        if (!result.ok) {
            return res.status(400).json({ ...result, pending: false, jobId: req.params.jobId });
        }
        res.json({
            ok: true,
            pending: false,
            jobId: req.params.jobId,
            log: result.log,
            fqbn: result.fqbn,
            exe: result.exe,
            hexPath: result.hexPath || null,
        });
    });

    app.get("/api/arduino/boards", async (_req, res) => {
        try {
            const result = await listArduinoBoards();
            if (!result.ok) {
                return res.status(503).json(result);
            }
            res.json(result);
        } catch (err) {
            res.status(500).json({
                ok: false,
                boards: [],
                errors: [err?.message || String(err)],
            });
        }
    });

    app.post("/api/arduino/upload", async (req, res) => {
        const sketch = req.body?.sketch;
        const sketchName = req.body?.sketchName || req.body?.label || "sketch";
        const fqbn = req.body?.fqbn || DEFAULT_FQBN;
        const port = req.body?.port;
        try {
            const result = await uploadArduinoSketch({ sketch, sketchName, fqbn, port });
            if (!result.ok) {
                return res.status(400).json(result);
            }
            res.json(result);
        } catch (err) {
            res.status(500).json({
                ok: false,
                errors: [err?.message || String(err)],
                log: "",
            });
        }
    });
}

module.exports = { mountArduinoRoutes };

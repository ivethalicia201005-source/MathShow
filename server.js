const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");
const fs = require("fs");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });
const rooms = new Map();

// En Render, configura un Persistent Disk con Mount Path /var/data y DATA_DIR=/var/data.
// En local se guarda en la carpeta del proyecto.
const dataDir = process.env.DATA_DIR || __dirname;
const leaderboardFile = path.join(dataDir, "leaderboard.json");
let leaderboard = [];
try {
  fs.mkdirSync(dataDir, { recursive: true });
  if (fs.existsSync(leaderboardFile)) {
    const saved = JSON.parse(fs.readFileSync(leaderboardFile, "utf8"));
    if (Array.isArray(saved)) leaderboard = saved;
  }
} catch (err) {
  console.error("No se pudo cargar la clasificación:", err.message);
}
function saveLeaderboard() {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const temp = leaderboardFile + ".tmp";
    fs.writeFileSync(temp, JSON.stringify(leaderboard, null, 2), "utf8");
    fs.renameSync(temp, leaderboardFile);
  } catch (err) {
    console.error("No se pudo guardar la clasificación:", err.message);
  }
}

app.use(express.static(__dirname));
app.get("/control", (req, res) => res.sendFile(path.join(__dirname, "index.html")));
app.get("/reto", (req, res) => res.sendFile(path.join(__dirname, "index.html")));
app.get("/resultados", (req, res) => res.sendFile(path.join(__dirname, "index.html")));
app.get("/", (req, res) => res.sendFile(path.join(__dirname, "index.html")));

function freshRoom(hostId) {
  let code;
  do { code = String(Math.floor(100000 + Math.random() * 900000)); } while (rooms.has(code));
  const room = {
    hostId,
    scores: [0, 0, 0],
    answers: [null, null, null],
    correct: 0,
    open: false,
    revealed: false,
    raceWinner: null,
    // Cada equipo puede tener tantos sockets conectados como necesite.
    teams: [new Set(), new Set(), new Set()]
  };
  rooms.set(code, room);
  return code;
}
function sendState(code) {
  const r = rooms.get(code);
  if (r) io.to(code).emit("state", {
    scores: r.scores,
    answers: r.answers,
    open: r.open,
    revealed: r.revealed,
    raceWinner: r.raceWinner,
    teamCounts: r.teams.map(team => team.size)
  });
}
function makeRaceQuestion(count) {
  const level = Math.min(3, 1 + Math.floor(count / 5));
  let a, b, answer, prompt;
  if (level === 1) {
    a = 2 + Math.floor(Math.random() * 18);
    b = 2 + Math.floor(Math.random() * 12);
    const op = ["+", "−", "×"][count % 3];
    answer = op === "+" ? a + b : op === "−" ? a - b : a * b;
    prompt = `¿Cuánto es ${a} ${op} ${b}?`;
  } else if (level === 2) {
    a = Math.floor(Math.random() * 31) - 15;
    b = Math.floor(Math.random() * 25) - 12;
    answer = a + b;
    prompt = `¿Cuánto es (${a}) + (${b})?`;
  } else {
    a = 2 + Math.floor(Math.random() * 8);
    b = 2 + Math.floor(Math.random() * 12);
    answer = 2 + Math.floor(Math.random() * 12);
    prompt = `Resuelve: ${a}x + ${b} = ${a * answer + b}. ¿Cuánto vale x?`;
  }
  return { prompt, answer, level: `Nivel ${level}` };
}
function publicLeaderboard() {
  return leaderboard.slice().sort((a, b) => b.score - a.score || a.avgMs - b.avgMs || a.created - b.created).slice(0, 10);
}

io.on("connection", socket => {
  socket.on("createRoom", () => {
    const code = freshRoom(socket.id);
    socket.join(code);
    socket.data.room = code;
    socket.data.role = "host";
    socket.emit("roomCreated", { room: code });
    sendState(code);
  });

  socket.on("joinRoom", ({ room, team }) => {
    const code = String(room || "");
    const r = rooms.get(code);
    if (!r) { socket.emit("joinError", "No existe esa sala. Revisa el código."); return; }
    team = Number(team);
    if (!Number.isInteger(team) || team < 0 || team > 2) { socket.emit("joinError", "Equipo no válido."); return; }
    // Se permite que muchos celulares se unan al mismo equipo.
    r.teams[team].add(socket.id);
    socket.join(code);
    socket.data.room = code;
    socket.data.team = team;
    socket.data.role = "player";
    socket.emit("joined", { team, teamCount: r.teams[team].size });
    sendState(code);
  });

  socket.on("roundStart", ({ room, correct }) => {
    const r = rooms.get(String(room));
    if (!r || r.hostId !== socket.id) return;
    r.correct = Number(correct);
    r.answers = [null, null, null];
    r.open = false;
    r.revealed = false;
    r.raceWinner = null;
    sendState(String(room));
  });

  socket.on("openAnswers", ({ room } = {}) => {
    const code = String(room || "");
    const r = rooms.get(code);

    if (!r) {
      socket.emit("openAnswersAck", { ok: false, message: "La sala ya no existe. Crea una nueva sala." });
      return;
    }
    if (r.hostId !== socket.id) {
      socket.emit("openAnswersAck", { ok: false, message: "No se reconoce al presentador de esta sala." });
      return;
    }
    if (r.raceWinner !== null || r.revealed) {
      socket.emit("openAnswersAck", { ok: false, message: "Esta ronda ya terminó. Inicia la siguiente ronda." });
      return;
    }

    r.answers = [null, null, null];
    r.open = true;
    r.revealed = false;
    sendState(code);
    socket.emit("openAnswersAck", { ok: true, message: "El servidor abrió las respuestas." });
  });

  socket.on("answer", ({ room, team, answer }) => {
    const code = String(room || "");
    const r = rooms.get(code);
    team = Number(team);
    answer = Number(answer);
    const isMember = !!r && socket.data.room === code && socket.data.role === "player" && socket.data.team === team && r.teams[team]?.has(socket.id);
    const ok = isMember && r.open && !r.revealed && r.answers[team] === null && Number.isInteger(answer) && answer >= 0 && answer <= 4;
    if (ok) {
      // El primer celular de cada equipo que responde registra la respuesta del equipo.
      r.answers[team] = answer;
      if (answer === r.correct && r.raceWinner === null) {
        r.raceWinner = team;
        r.open = false;
      }
      sendState(code);
    }
    socket.emit("answerAck", { ok });
  });

  socket.on("reveal", ({ room }) => {
    const r = rooms.get(String(room));
    if (!r || r.hostId !== socket.id || r.revealed) return;
    r.open = false;
    r.revealed = true;
    if (r.raceWinner !== null) r.scores[r.raceWinner] += 100;
    sendState(String(room));
  });

  socket.on("raceStart", participant => {
    const name = String(participant?.name || "").trim().slice(0, 24);
    const grade = String(participant?.grade || "").trim().slice(0, 8);
    const group = String(participant?.group || "").trim().slice(0, 12);
    if (!name || !grade || !group) { socket.emit("joinError", "Completa apodo, grado y grupo."); return; }
    if (socket.data.raceTimer) clearTimeout(socket.data.raceTimer);
    socket.data.race = {
      name, grade, group, score: 0, start: Date.now(), count: 0,
      question: makeRaceQuestion(0), questionAt: Date.now(), timeTotal: 0, finished: false
    };
    socket.emit("raceStarted", { remaining: 180000 });
    socket.emit("raceQuestion", { prompt: socket.data.race.question.prompt, count: 0, level: socket.data.race.question.level });
    socket.data.raceTimer = setTimeout(() => finishRace(socket), 180000);
  });

  socket.on("raceAnswer", ({ value }) => {
    const p = socket.data.race;
    if (!p || p.finished) return;
    const submitted = Number(value);
    if (!Number.isFinite(submitted) || !Number.isInteger(submitted)) {
      socket.emit("raceAnswerResult", { correct: false, score: p.score });
      return;
    }
    const correct = submitted === p.question.answer;
    if (correct) {
      p.timeTotal += Date.now() - p.questionAt;
      p.score++;
      p.count++;
      p.question = makeRaceQuestion(p.count);
      p.questionAt = Date.now();
    }
    socket.emit("raceAnswerResult", { correct, score: p.score });
    if (correct) socket.emit("raceQuestion", { prompt: p.question.prompt, count: p.count, level: p.question.level });
  });

  socket.on("getLeaderboard", () => socket.emit("leaderboard", publicLeaderboard()));

  socket.on("disconnect", () => {
    if (socket.data.raceTimer) clearTimeout(socket.data.raceTimer);
    const code = socket.data.room;
    if (!code) return;
    const r = rooms.get(code);
    if (!r) return;
    if (socket.data.role === "player" && Number.isInteger(socket.data.team)) {
      r.teams[socket.data.team]?.delete(socket.id);
      sendState(code);
    }
    if (socket.data.role === "host" && r.hostId === socket.id) {
      rooms.delete(code);
      io.to(code).emit("state", { scores: [0, 0, 0], answers: [null, null, null], open: false, revealed: false, closed: true });
    }
  });
});

function finishRace(socket) {
  const p = socket.data.race;
  if (!p || p.finished) return;
  p.finished = true;
  const elapsed = Math.min(180000, Date.now() - p.start);
  const result = {
    name: p.name,
    grade: p.grade,
    group: p.group,
    score: p.score,
    elapsed,
    avgMs: p.score ? p.timeTotal / p.score : Number.MAX_SAFE_INTEGER,
    created: Date.now()
  };
  leaderboard.push(result);
  saveLeaderboard();
  const sorted = leaderboard.slice().sort((a, b) => b.score - a.score || a.avgMs - b.avgMs || a.created - b.created);
  result.rank = sorted.findIndex(item => item === result) + 1;
  socket.emit("raceFinished", { score: p.score, elapsed, grade: p.grade, group: p.group, rank: result.rank, totalAttempts: leaderboard.length });
}

const port = process.env.PORT || 3000;
server.listen(port, "0.0.0.0", () => console.log(`MODO X listo en puerto ${port}`));

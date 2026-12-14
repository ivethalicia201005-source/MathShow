const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");
const fs = require("fs");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });
const rooms = new Map();

// En Render, configura un Persistent Disk con Mount Path /var/data
// y la variable DATA_DIR=/var/data.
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

// Clasificación independiente para cada minijuego.
const gameResultsFile = path.join(dataDir, "game-results.json");
let gameResults = [];

try {
  if (fs.existsSync(gameResultsFile)) {
    const saved = JSON.parse(fs.readFileSync(gameResultsFile, "utf8"));
    if (Array.isArray(saved)) gameResults = saved;
  }
} catch (err) {
  console.error("No se pudo cargar la clasificación de juegos:", err.message);
}

// Migra resultados históricos a Cálculo contra Tiempo.
let migratedLegacy = false;

for (const old of leaderboard) {
  const exists = gameResults.some(r =>
    r.game === "calculo" &&
    r.name === old.name &&
    r.grade === old.grade &&
    r.group === old.group &&
    r.created === old.created
  );

  if (!exists) {
    gameResults.push({
      game: "calculo",
      name: old.name,
      grade: old.grade,
      group: old.group,
      score: Number(old.score) || 0,
      elapsed: Number(old.elapsed) || 180000,
      created: Number(old.created) || Date.now()
    });

    migratedLegacy = true;
  }
}

function saveGameResults() {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const temp = gameResultsFile + ".tmp";
    fs.writeFileSync(temp, JSON.stringify(gameResults, null, 2), "utf8");
    fs.renameSync(temp, gameResultsFile);
  } catch (err) {
    console.error("No se pudo guardar la clasificación de juegos:", err.message);
  }
}

if (migratedLegacy) saveGameResults();

const gameIds = new Set([
  "raceGame",
  "memoryGame",
  "textGame",
  "targetGame",
  "shopGame",
  "calculo"
]);

function sortResults(rows) {
  return rows.slice().sort((a, b) =>
    b.score - a.score ||
    a.elapsed - b.elapsed ||
    a.created - b.created
  );
}

function getGameBoards() {
  const games = {};

  for (const id of gameIds) {
    games[id] = sortResults(
      gameResults.filter(r => r.game === id)
    ).slice(0, 50);
  }

  const totals = new Map();

  for (const r of gameResults) {
    const key = `${r.name.toLowerCase()}|${r.grade}|${r.group.toLowerCase()}`;

    const old = totals.get(key) || {
      name: r.name,
      grade: r.grade,
      group: r.group,
      score: 0,
      games: 0,
      elapsed: 0
    };

    old.score += r.score;
    old.games += 1;
    old.elapsed += r.elapsed;
    totals.set(key, old);
  }

  const general = [...totals.values()]
    .sort((a, b) => b.score - a.score || a.elapsed - b.elapsed)
    .slice(0, 50);

  return { games, general };
}

// API para consultar y guardar resultados de los minijuegos.
app.use(express.json({ limit: "32kb" }));

app.get("/api/game-results", (req, res) => {
  res.json(getGameBoards());
});

app.post("/api/game-results", (req, res) => {
  const body = req.body || {};
  const game = String(body.game || "");
  const name = String(body.name || "").trim().slice(0, 24);
  const grade = String(body.grade || "").trim().slice(0, 24);
  const group = String(body.group || "").trim().slice(0, 12);
  const score = Number(body.score);
  const elapsed = Number(body.elapsed);

  if (
    !gameIds.has(game) ||
    !name ||
    !grade ||
    !group ||
    !Number.isFinite(score) ||
    score < 0 ||
    score > 10000 ||
    !Number.isFinite(elapsed) ||
    elapsed < 0 ||
    elapsed > 3600000
  ) {
    return res.status(400).json({
      ok: false,
      message: "Datos de resultado no válidos."
    });
  }

  const result = {
    game,
    name,
    grade,
    group,
    score: Math.floor(score),
    elapsed: Math.floor(elapsed),
    created: Date.now()
  };

  gameResults.push(result);
  saveGameResults();

  res.json({
    ok: true,
    result,
    boards: getGameBoards()
  });
});

app.use(express.static(__dirname));

app.get("/control", (req, res) =>
  res.sendFile(path.join(__dirname, "index.html"))
);

app.get("/reto", (req, res) =>
  res.sendFile(path.join(__dirname, "index.html"))
);

app.get("/resultados", (req, res) =>
  res.sendFile(path.join(__dirname, "index.html"))
);

app.get("/", (req, res) =>
  res.sendFile(path.join(__dirname, "index.html"))
);

function freshRoom(hostId) {
  let code;

  do {
    code = String(Math.floor(100000 + Math.random() * 900000));
  } while (rooms.has(code));

  const room = {
    hostId,
    scores: [0, 0, 0],
    answers: [null, null, null],
    correct: 0,
    open: false,
    revealed: false,
    raceWinner: null,
    teams: [new Set(), new Set(), new Set()]
  };

  rooms.set(code, room);
  return code;
}

function sendState(code) {
  const r = rooms.get(code);

  if (r) {
    io.to(code).emit("state", {
      scores: r.scores,
      answers: r.answers,
      open: r.open,
      revealed: r.revealed,
      raceWinner: r.raceWinner,
      teamCounts: r.teams.map(team => team.size)
    });
  }
}

function makeRaceQuestion(count) {
  const level = Math.min(3, 1 + Math.floor(count / 5));
  const max = level === 1 ? 7 : 10;
  const kind = Math.floor(Math.random() * max);
  let a, b, answer, prompt;

  if (kind === 0) {
    a = 5 + Math.floor(Math.random() * (level * 25));
    b = 2 + Math.floor(Math.random() * (level * 12));
    const op = ["+", "−", "×", "÷"][count % 4];
    if (op === "÷") a = b * (2 + Math.floor(Math.random() * 10));
    answer = op === "+" ? a + b : op === "−" ? a - b : op === "×" ? a * b : a / b;
    prompt = `¿Cuánto es ${a} ${op} ${b}?`;
  } else if (kind === 1) {
    const d = 2 + Math.floor(Math.random() * (level * 3));
    const n = 1 + Math.floor(Math.random() * (d - 1));
    const k = 2 + Math.floor(Math.random() * 8);
    answer = n * k;
    prompt = `¿Cuánto es ${n}/${d} de ${d * k}?`;
  } else if (kind === 2) {
    a = 2 + Math.floor(Math.random() * 10); b = 2 + Math.floor(Math.random() * 10);
    const c = 1 + Math.floor(Math.random() * 10);
    answer = a + b * c; prompt = `Resuelve: ${a} + ${b} × ${c}`;
  } else if (kind === 3) {
    a = 2 + Math.floor(Math.random() * 10); answer = a * a; prompt = `¿Cuánto es ${a}²?`;
  } else if (kind === 4) {
    a = 2 + Math.floor(Math.random() * 14); answer = a; prompt = `¿Cuánto es √${a * a}?`;
  } else if (kind === 5) {
    a = (1 + Math.floor(Math.random() * 20)) * 10;
    const pct = [10, 20, 25, 50][Math.floor(Math.random() * 4)];
    answer = a * pct / 100; prompt = `¿Cuánto es el ${pct}% de ${a}?`;
  } else if (kind === 6) {
    a = 1 + Math.floor(Math.random() * 9); b = 1 + Math.floor(Math.random() * 9);
    answer = Number((a / 10 + b / 10).toFixed(1)); prompt = `${(a / 10).toFixed(1)} + ${(b / 10).toFixed(1)} = ?`;
  } else if (kind === 7) {
    a = 2 + Math.floor(Math.random() * 15); b = 2 + Math.floor(Math.random() * 15);
    answer = a - b; prompt = `${a} − ${b} = ? (considera el signo)`;
  } else {
    a = 2 + Math.floor(Math.random() * 9); b = 2 + Math.floor(Math.random() * 9);
    answer = -(a * b); prompt = `${a} × (−${b}) = ?`;
  }
  return { prompt, answer, level: `Nivel ${level}` };
}

function publicLeaderboard() {
  return leaderboard
    .slice()
    .sort((a, b) =>
      b.score - a.score ||
      a.avgMs - b.avgMs ||
      a.created - b.created
    )
    .slice(0, 3);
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

    if (!r) {
      socket.emit("joinError", "No existe esa sala. Revisa el código.");
      return;
    }

    team = Number(team);

    if (!Number.isInteger(team) || team < 0 || team > 2) {
      socket.emit("joinError", "Equipo no válido.");
      return;
    }

    r.teams[team].add(socket.id);
    socket.join(code);
    socket.data.room = code;
    socket.data.team = team;
    socket.data.role = "player";

    socket.emit("joined", {
      team,
      teamCount: r.teams[team].size
    });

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
      socket.emit("openAnswersAck", {
        ok: false,
        message: "La sala ya no existe. Crea una nueva sala."
      });
      return;
    }

    if (r.hostId !== socket.id) {
      socket.emit("openAnswersAck", {
        ok: false,
        message: "No se reconoce al presentador de esta sala."
      });
      return;
    }

    if (r.raceWinner !== null || r.revealed) {
      socket.emit("openAnswersAck", {
        ok: false,
        message: "Esta ronda ya terminó. Inicia la siguiente ronda."
      });
      return;
    }

    r.answers = [null, null, null];
    r.open = true;
    r.revealed = false;

    sendState(code);

    socket.emit("openAnswersAck", {
      ok: true,
      message: "El servidor abrió las respuestas."
    });
  });

  socket.on("answer", ({ room, team, answer }) => {
    const code = String(room || "");
    const r = rooms.get(code);

    team = Number(team);
    answer = Number(answer);

    const isMember =
      !!r &&
      socket.data.room === code &&
      socket.data.role === "player" &&
      socket.data.team === team &&
      r.teams[team]?.has(socket.id);

    const ok =
      isMember &&
      r.open &&
      !r.revealed &&
      r.answers[team] === null &&
      Number.isInteger(answer) &&
      answer >= 0 &&
      answer <= 4;

    if (ok) {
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

    if (r.raceWinner !== null) {
      r.scores[r.raceWinner] += 100;
    }

    sendState(String(room));
  });

  // Cálculo contra Tiempo: duración oficial de 3 minutos.
  socket.on("raceStart", participant => {
    const name = String(participant?.name || "").trim().slice(0, 24);
    const grade = String(participant?.grade || "").trim().slice(0, 8);
    const group = String(participant?.group || "").trim().slice(0, 12);

    if (!name || !grade || !group) {
      socket.emit("joinError", "Completa apodo, grado y grupo.");
      return;
    }

    if (socket.data.raceTimer) {
      clearTimeout(socket.data.raceTimer);
      socket.data.raceTimer = null;
    }

    const start = Date.now();

    socket.data.race = {
      name,
      grade,
      group,
      score: 0,
      start,
      endAt: start + 180000,
      count: 0,
      question: makeRaceQuestion(0),
      questionAt: start,
      timeTotal: 0,
      finished: false
    };

    socket.emit("raceStarted", {
      remaining: 180000
    });

    socket.emit("raceQuestion", {
      prompt: socket.data.race.question.prompt,
      count: 0,
      level: socket.data.race.question.level
    });

    socket.data.raceTimer = setTimeout(() => {
      finishRace(socket);
    }, 180000);
  });

  // Respuestas de Cálculo contra Tiempo.
  socket.on("raceAnswer", ({ value } = {}) => {
    const p = socket.data.race;

    if (!p || p.finished) return;

    // No aceptar respuestas después del límite de tiempo.
    if (Date.now() >= p.endAt) {
      finishRace(socket);
      return;
    }

    const correct = Number(value) === p.question.answer;

    if (correct) {
      p.timeTotal += Date.now() - p.questionAt;
      p.score++;
      p.count++;

      p.question = makeRaceQuestion(p.count);
      p.questionAt = Date.now();
    }

    socket.emit("raceAnswerResult", {
      correct,
      score: p.score
    });

    if (correct) {
      socket.emit("raceQuestion", {
        prompt: p.question.prompt,
        count: p.count,
        level: p.question.level
      });
    }
  });

  socket.on("getLeaderboard", () => {
    socket.emit("leaderboard", publicLeaderboard());
  });

  socket.on("disconnect", () => {
    if (socket.data.raceTimer) {
      clearTimeout(socket.data.raceTimer);
      socket.data.raceTimer = null;
    }

    const code = socket.data.room;

    if (!code) return;

    const r = rooms.get(code);

    if (!r) return;

    if (
      socket.data.role === "player" &&
      Number.isInteger(socket.data.team)
    ) {
      r.teams[socket.data.team]?.delete(socket.id);
      sendState(code);
    }

    if (socket.data.role === "host" && r.hostId === socket.id) {
      rooms.delete(code);

      io.to(code).emit("state", {
        scores: [0, 0, 0],
        answers: [null, null, null],
        open: false,
        revealed: false,
        closed: true
      });
    }
  });
});

function finishRace(socket) {
  const p = socket.data.race;

  if (!p || p.finished) return;

  p.finished = true;

  // Detener el temporizador para evitar finalizaciones duplicadas.
  if (socket.data.raceTimer) {
    clearTimeout(socket.data.raceTimer);
    socket.data.raceTimer = null;
  }

  const elapsed = Math.min(180000, Date.now() - p.start);

  const result = {
    name: p.name,
    grade: p.grade,
    group: p.group,
    score: p.score,
    elapsed,
    avgMs: p.score
      ? p.timeTotal / p.score
      : Number.MAX_SAFE_INTEGER,
    created: Date.now()
  };

  leaderboard.push(result);
  saveLeaderboard();

  const gameResult = {
    game: "calculo",
    name: p.name,
    grade: p.grade,
    group: p.group,
    score: p.score,
    elapsed,
    created: Date.now()
  };

  gameResults.push(gameResult);
  saveGameResults();

  const sorted = sortResults(
    gameResults.filter(r => r.game === "calculo")
  );

  const rank = sorted.findIndex(r =>
    r.created === gameResult.created &&
    r.name === p.name
  ) + 1;

  socket.emit("raceFinished", {
    score: p.score,
    elapsed,
    grade: p.grade,
    group: p.group,
    rank,
    totalAttempts: sorted.length
  });
}

const port = process.env.PORT || 3000;

server.listen(port, "0.0.0.0", () => {
  console.log(`MODO X listo en puerto ${port}`);
});

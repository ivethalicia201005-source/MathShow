
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });
const rooms = new Map();

app.use(express.static(__dirname));
app.get("/control", (req,res)=>res.sendFile(path.join(__dirname,"index.html")));
app.get("/", (req,res)=>res.sendFile(path.join(__dirname,"index.html")));

function freshRoom(hostId) {
  let code;
  do { code = String(Math.floor(100000 + Math.random()*900000)); } while (rooms.has(code));
  const room = { hostId, scores:[0,0,0], answers:[null,null,null], correct:0, open:false, revealed:false, teams:{} };
  rooms.set(code, room);
  return code;
}
function sendState(code) {
  const r=rooms.get(code);
  if(r) io.to(code).emit("state",{scores:r.scores,answers:r.answers,open:r.open,revealed:r.revealed});
}
io.on("connection", socket=>{
  socket.on("createRoom", ()=>{
    const code=freshRoom(socket.id);
    socket.join(code);
    socket.data.room=code; socket.data.role="host";
    socket.emit("roomCreated",{room:code});
    sendState(code);
  });
  socket.on("joinRoom", ({room,team})=>{
    const r=rooms.get(String(room));
    if(!r){socket.emit("joinError","No existe esa sala. Revisa el código.");return;}
    team=Number(team);
    if(!Number.isInteger(team)||team<0||team>2){socket.emit("joinError","Equipo no válido.");return;}
    const previous=r.teams[team];
    if(previous && previous!==socket.id){socket.emit("joinError","Ese equipo ya está conectado desde otro celular.");return;}
    r.teams[team]=socket.id;
    socket.join(String(room)); socket.data.room=String(room);socket.data.team=team;socket.data.role="player";
    socket.emit("joined",{team});sendState(String(room));
  });
  socket.on("roundStart",({room,correct})=>{
    const r=rooms.get(String(room)); if(!r||r.hostId!==socket.id)return;
    r.correct=Number(correct);r.answers=[null,null,null];r.open=false;r.revealed=false;sendState(String(room));
  });
  socket.on("openAnswers",({room})=>{
    const r=rooms.get(String(room));if(!r||r.hostId!==socket.id)return;
    r.answers=[null,null,null];r.open=true;r.revealed=false;sendState(String(room));
  });
  socket.on("answer",({room,team,answer})=>{
    const r=rooms.get(String(room));team=Number(team);answer=Number(answer);
    const ok=!!r&&r.open&&!r.revealed&&r.teams[team]===socket.id&&r.answers[team]===null&&Number.isInteger(answer)&&answer>=0&&answer<=4;
    if(ok){r.answers[team]=answer;sendState(String(room));}
    socket.emit("answerAck",{ok});
  });
  socket.on("reveal",({room})=>{
    const r=rooms.get(String(room));if(!r||r.hostId!==socket.id||r.revealed)return;
    r.open=false;r.revealed=true;
    r.answers.forEach((a,i)=>{if(a!==null&&a===r.correct)r.scores[i]+=100;});
    sendState(String(room));
  });
  socket.on("disconnect",()=>{
    const code=socket.data.room;if(!code)return;
    const r=rooms.get(code);if(!r)return;
    if(socket.data.role==="player"&&r.teams[socket.data.team]===socket.id)delete r.teams[socket.data.team];
    if(socket.data.role==="host"){rooms.delete(code);io.to(code).emit("state",{scores:[0,0,0],answers:[null,null,null],open:false,revealed:false,closed:true});}
  });
});
const port=process.env.PORT||3000;
server.listen(port,"0.0.0.0",()=>console.log(`Math Show listo en puerto ${port}`));

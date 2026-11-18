from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
import json, socket, os, threading
ROOT=os.path.dirname(os.path.abspath(__file__))
PORT=8000
lock=threading.Lock()
state={"open":False,"answers":[None,None,None],"scores":[0,0,0],"correct":None}
class H(BaseHTTPRequestHandler):
 def send(self,obj,ctype="application/json; charset=utf-8",code=200):
  raw=obj.encode() if isinstance(obj,str) else json.dumps(obj).encode()
  self.send_response(code);self.send_header("Content-Type",ctype);self.send_header("Access-Control-Allow-Origin","*");self.send_header("Cache-Control","no-store");self.send_header("Content-Length",str(len(raw)));self.end_headers();self.wfile.write(raw)
 def do_GET(self):
  path=self.path.split("?")[0]
  if path=="/":path="/index.html"
  if path=="/control":path="/index.html"
  if path=="/api/state":
   with lock:self.send(state.copy())
   return
  full=os.path.join(ROOT,path.lstrip("/"))
  if os.path.isfile(full):
   c="image/svg+xml" if full.endswith(".svg") else "text/html; charset=utf-8"
   with open(full,"rb") as f:data=f.read()
   self.send(data.decode("utf-8"),c);return
  self.send("No encontrado",code=404)
 def do_POST(self):
  global state
  try:d=json.loads(self.rfile.read(int(self.headers.get("Content-Length","0"))) or b"{}")
  except:self.send({"ok":False},code=400);return
  with lock:
   if self.path=="/api/answer":
    t=int(d.get("team",-1));a=int(d.get("answer",-1))
    if not state["open"] or t not in range(3) or a not in range(5) or state["answers"][t] is not None:self.send({"ok":False});return
    state["answers"][t]=a;self.send({"ok":True});return
   if self.path=="/api/open":
    state["open"]=True;state["answers"]=[None,None,None];self.send({"ok":True});return
   if self.path=="/api/reveal":
    # La respuesta correcta se envía desde el presentador mediante la pregunta activa.
    # Valor por defecto actualizado por el endpoint /api/correct.
    if state["correct"] is not None:
     for i,a in enumerate(state["answers"]):
      if a==state["correct"]:state["scores"][i]+=100
    state["open"]=False;self.send({"ok":True,"scores":state["scores"],"answers":state["answers"]});return
   if self.path=="/api/correct":
    state["correct"]=int(d.get("correct",0));self.send({"ok":True});return
   if self.path=="/api/reset":
    state={"open":False,"answers":[None,None,None],"scores":[0,0,0],"correct":None};self.send({"ok":True});return
  self.send({"ok":False},code=404)
 def log_message(self,*args):pass
def ip():
 s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM)
 try:s.connect(("8.8.8.8",80));v=s.getsockname()[0]
 except:v="127.0.0.1"
 finally:s.close()
 return v
if __name__=="__main__":
 srv=ThreadingHTTPServer(("0.0.0.0",PORT),H)
 print("\\nMATH SHOW listo")
 print("Computadora: http://localhost:8000")
 print(f"Celulares:   http://{ip()}:{PORT}/control")
 print("No cierres esta ventana. Ctrl+C para detener.\\n")
 srv.serve_forever()

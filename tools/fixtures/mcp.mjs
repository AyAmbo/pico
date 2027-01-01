export const mock = `
const rl = require("node:readline").createInterface({ input: process.stdin });
rl.on("line", s => {
  const {id,method,params} = JSON.parse(s);
  if(id==null)return;
  const result = method==="initialize" ? {protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"pico-local-test",version:"0.1.0"}} :
    method==="tools/list" ? {tools:[{name:"ping",description:"A local health check",inputSchema:{type:"object",properties:{}}}]} :
    method==="tools/call" ? {content:[{type:"text",text:"pong-local-test"}]} : {};
  console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
});`;
export const server = { command: "node", args: ["-e", mock], exposure: "direct" };

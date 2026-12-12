const OS_ENV = new Set(["HOME", "USERPROFILE", "PATH", "APPDATA", "LOCALAPPDATA",
  "HOMEDRIVE", "HOMEPATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "COMSPEC", "XDG_CONFIG_HOME"]);

// Explicit child-process environment keeps worker and database credentials
// out of the provider runtime. Use the operator's existing CLI login only.
export function copilotOptions(workingDirectory,env){
  const narrow=Object.fromEntries(Object.entries(env).filter(([key,value])=>
    OS_ENV.has(key.toUpperCase()) && typeof value==="string"));
  return {
    mode:"coding-agent",
    runtime:{kind:"spawned-stdio",workingDirectory,env:narrow},
    github:{useLoggedInUser:true},
    observability:{logLevel:"error"},
  };
}

export async function startAuthenticated(client){
  await client.start();
  const status=await client.getAuthStatus();
  if(status?.isAuthenticated!==true)
    throw Error("Sign in to Copilot CLI on the trusted computer and retry.");
}

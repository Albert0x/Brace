import { describe, expect, it } from "vitest";
import { absolute, createService, deployment, identifier, quote, type Project } from "./remoteTasks";

const project:Project={kind:"static",local:"dist",root:"/srv/site",health:"",service:""};
const version="v1700000000000";

describe("SSH deployment",()=>{
  it("accepts spaces and quotes without breaking out of a single argument",()=>{
    expect(quote("a'b")).toBe("'a'\\''b'");
    expect(absolute("/srv/site name")).toBe("'/srv/site name'");
    for (const path of ["/","../dir","/srv/../a","/srv/a\nb"]) expect(()=>absolute(path)).toThrow();
    for (const name of ["--help","a;b","a b","$HOME",""]) expect(()=>identifier(name)).toThrow();
  });
  it("keeps preflight, validation and switch in order",()=>{
    const {activate,preflight}=deployment(project,version);
    expect(preflight).toContain("test -w");
    expect(preflight).not.toContain("mv -T");
    expect(activate.indexOf("test -f index.html")).toBeLessThan(activate.indexOf('switch "$next"'));
    expect(activate).toContain('switch "$prev"');
    expect(activate).toContain(".brace-lock");
  });
  it("blocks invalid versions, URL schemes, services and root deployments",()=>{
    expect(()=>deployment(project,"../../home")).toThrow();
    for(const patch of [{root:"/srv"},{health:"file:///etc/passwd"},{health:"https://host/\nx"}]) {
      expect(()=>deployment({...project,...patch},version)).toThrow();
    }
    expect(()=>deployment({...project,kind:"node",service:"--all"},version)).toThrow();
  });
  it("never creates a root unit or interpolates arbitrary service directives",()=>{
    const p={...project,kind:"node" as const,service:"demo"};
    expect(()=>createService(p,"root","app.js")).toThrow();
    expect(()=>createService(p,"deploy","app.js\\nExecStart=oops")).toThrow();
    expect(createService(p,"deploy","app.js")).toContain("WorkingDirectory=/srv/site/current");
  });
  it("restores the prior service after a failed health check",()=>{
    for (const kind of ["node","java","fastapi","compose","docker"] as const) {
      const {activate}=deployment({...project,kind,service:"demo",health:"http://localhost:8000/health"},version);
      expect(activate).toContain("if restart && curl");
      expect(activate).toContain('switch "$prev" && restart');
      expect(activate).toContain(kind==="compose"||kind==="docker"?"docker compose":"systemctl restart");
    }
  });
});

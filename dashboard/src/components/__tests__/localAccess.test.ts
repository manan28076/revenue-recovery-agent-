import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {apiFetch,getSecret,setSecret} from "../../api";
describe("local access token handling",()=>{
  beforeEach(()=>{localStorage.clear();sessionStorage.clear();window.fetch=vi.fn().mockResolvedValue({ok:true});});
  afterEach(()=>vi.restoreAllMocks());
  it("never uses a previous localStorage admin token",()=>{
    localStorage.setItem("ADMIN_API_SECRET","legacy");
    expect(getSecret()).toBe("");
    setSecret("operator-local");
    expect(getSecret()).toBe("operator-local");
    expect(localStorage.getItem("ADMIN_API_SECRET")).toBeNull();
  });
  it("uses current session token only on relative local API paths, without redirects",async()=>{
    setSecret("viewer-local");
    await apiFetch("/api/report",{headers:{"X-Test":"1"}});
    const [path,init]=(window.fetch as any).mock.calls[0];
    expect(path).toBe("/api/report");
    expect(init.headers.get("Authorization")).toBe("Bearer viewer-local");
    expect(init.headers.get("X-Test")).toBe("1");
    expect(init.redirect).toBe("error");
    expect(init.cache).toBe("no-store");
    expect(()=>apiFetch("http://outside.invalid/api/report")).toThrow();
    expect(()=>apiFetch("//outside.invalid/api/report")).toThrow();
    expect((window.fetch as any).mock.calls.length).toBe(1);
  });
  it("clears the token on disconnect",async()=>{
    setSecret("viewer-local");setSecret("");
    expect(sessionStorage.getItem("SIMULATION_ACCESS_TOKEN")).toBeNull();
    expect(getSecret()).toBe("");
    await apiFetch("/api/session");
    expect((window.fetch as any).mock.calls[0][1].headers.get("Authorization")).toBeNull();
  });
});

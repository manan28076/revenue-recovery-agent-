import {describe,it,expect} from "vitest";
import {validatedApiOrigin,resolveApiPath} from "../../api";
describe("hosted demo API origin",()=>{
  const base="https://isolated-demo.onrender.com";
  it("allows exact Render HTTPS origin and builds both relative and configured API URLs",()=>{
    expect(validatedApiOrigin(base)).toBe(base);
    expect(resolveApiPath("/api/report",base)).toBe(base+"/api/report");
    expect(resolveApiPath(base+"/api/report",base)).toBe(base+"/api/report");
    expect(resolveApiPath("/api/report","")).toBe("/api/report");
  });
  it("rejects non-Render origins, wildcard and paths",()=>{
    for(const value of ["http://isolated-demo.onrender.com","https://isolated-demo.onrender.com.evil.invalid","https://isolated-demo.onrender.com/","https://evil.invalid", "https://user@isolated-demo.onrender.com","https://isolated-demo.onrender.com:999","*"])
      expect(()=>validatedApiOrigin(value)).toThrow();
  });
  it("blocks arbitrary destinations and traversal",()=>{
    for(const value of ["https://other.onrender.com/api/report","//evil.invalid/api/report","/api/../secret","/api/%2e%2e/secret","/api/\\evil.invalid","/other"])
      expect(()=>resolveApiPath(value,base)).toThrow();
  });
});

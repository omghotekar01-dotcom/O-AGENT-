import test from "node:test";
import assert from "node:assert/strict";
import {validateConversationLink} from "../src/conversation-links.mjs";
const base={provider:"chatgpt",title:"Existing chat",project:"Work",url:"https://chatgpt.com/c/12345678-abcd"};
test("only exact private conversation routes are accepted",()=>{
  assert.deepEqual(validateConversationLink(base),base);
  for(const url of ["https://chatgpt.com/share/12345678","https://chatgpt.com.evil.test/c/12345678","https://chatgpt.com/c/12345678?token=secret","https://user:pass@chatgpt.com/c/12345678","http://chatgpt.com/c/12345678","https://chatgpt.com:8443/c/12345678","https://chatgpt.com/c/12345678#token","https://chatgpt.com/c/%2f12345678"])
    assert.throws(()=>validateConversationLink({...base,url}),/private conversation URL/);
  assert.throws(()=>validateConversationLink({...base,provider:"claude"}),/private conversation URL/);
  assert.throws(()=>validateConversationLink({...base,provider:"__proto__"}),/supported provider/);
  assert.throws(()=>validateConversationLink({...base,title:"\n"}),/title/);
});

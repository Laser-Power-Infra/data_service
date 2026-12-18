// The messages node's JSON.parse gives for bad pages: the json-errors.json the Rust test of fetch.rs compares with.
//   docker run --rm -v <this folder>:/fx data_service-data-service node /fx/json-errors.mjs > json-errors.json
const long = "<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head><body>x</body></html>";
const cases = ["", "   ", "<html>oops</html>", "Bad Gateway", long, "[", "[{\"a\":\"b\"},", "[{\"a\":", "[{\"a\":\"b", "[{\"a\"", "[1,]", "[] x", "[]\n\nx", "undefined", "NaN", "Infinity", "[object Object]", "undefined ", "  undefined",
  "{'a':1}", "[1 2]", "nul", "tru", "-", "[1.]", "\"abc", "[\"a\nb\"]", "Not Found\nline2", "x", "  <", "{", "{\"a\" 1}", "[}", "]", "1e", "[01]",
  "[1", "{\"a\":1", "{\"a\":1,", "{\"a\":1,}", "{\"a\":1,'b':2}", "[\"\\x\"]", "[\"\\u12G4\"]", "[\"\\u12", "[\"a\\", "nulx", "nu1", "nu\"", "t", "fals", "[tru]", "[1,2", "[\"a\" \"b\"]", "{\"a\":1 \"b\":2}", "{\"a\":}", "{1:2}", "[-]", "[-a]", "[1e+]", "1.5.2", "[0x1]", "[1]]", "{}x", "\"a\"\"b\"",
  "<html><head><title>Gateway timeout</title></head></html>", "abcdefghijklmnopqrstuvwxyz", "[1,2,3,4,5,6,7,8,9,10,11,12,x]", "[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,x,1,2,3,4,5,6,7,8,9,10,11,12]",
  "0123456789012345678x", "012345678901234567890x", "\u00e9\u00e9\u00e9<", "\"\ud83d\ude00\"x", "[\"\t\"]", "\r\n\r\n<", "\r\r\n<", "[\r\n1 2]", "{\"a\":[1,2,{\"b\":tru}]}", "[1,2]\n[3]"];
console.log(JSON.stringify(cases.map((c) => { try { JSON.parse(c); return [c, null]; } catch (e) { return [c, e.message]; } })));

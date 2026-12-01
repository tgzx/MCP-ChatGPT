import {jsonResult,textResult} from './result.mjs';

// Only read_file uses this envelope. Legacy raw text and optional metadata
// blocks remain unchanged; JSON protects significant whitespace at the edge.
export function formatReadFileResult(text,metadata,returnFormat,includeMetadata){
 if(returnFormat==='json')return jsonResult({text,...metadata});
 const result=textResult(text);
 if(includeMetadata)result.content.push({type:'text',text:JSON.stringify(metadata)});
 return result;
}

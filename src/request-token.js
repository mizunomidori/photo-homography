export function createRequestToken(){
  let current=0;
  return{
    next(){return ++current;},
    isCurrent(token){return token===current;}
  };}

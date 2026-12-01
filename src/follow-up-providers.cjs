"use strict";
function createFollowUpProviders({workAdapters,githubSource}){
  async function prepare({provider,source,githubRepo,number,to,body}){
    if(provider==="github"){
      const repo=githubRepo.repo,expectedAccount=githubRepo.account;
      const item=await githubSource.target({fullName:repo.fullName,repoId:repo.id,number,expectedAccount});
      return {provider,action:"comment",body,accountLabel:"@"+item.account.login,account:item.account,repoId:repo.id,fullName:repo.fullName,
        number:item.number,itemId:item.id,itemUrl:item.url,expectedTitle:item.title,
        targetLabel:repo.fullName+" #"+item.number+" · "+item.title,targetUrl:item.url};
    }
    if(!source || source.provider!==provider || !["gmail","notion"].includes(provider))throw Error("Choose a selected thread or page.");
    const id=source.id,accountKey=source.accountKey;
    if(provider==="gmail" && (typeof to!=="string" || to.length>254 || !/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z0-9-]+$/.test(to)))throw Error("Enter one complete recipient email address.");
    const target=await workAdapters.target(provider,{id,accountKey});
    if(target.id!==id || target.accountKey!==accountKey)throw Error("The selected account or source changed.");
    const common={provider,body,accountKey,targetId:id,expectedTitle:target.title,targetLabel:target.title||"Untitled thread",targetUrl:source.url};
    if(provider==="gmail")return {...common,action:"reply",to,subject:target.title,accountLabel:target.address,addressApproved:target.address,replyId:target.replyId};
    return {...common,action:"append",accountLabel:target.accountLabel,botId:target.botId};
  }
  async function dispatch(operation,beforeDispatch){
    if(typeof beforeDispatch!=="function")throw Error("An explicit dispatch reservation is required.");
    if(operation.provider==="github")return githubSource.comment({...operation,expectedAccount:operation.account,beforeDispatch});
    return workAdapters.write(operation.provider,{...operation,id:operation.targetId,beforeDispatch});
  }
  return {prepare,dispatch};
}
module.exports={createFollowUpProviders};

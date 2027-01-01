// Component tests only. Bundled in memory by component.test.mjs, never by the application.
import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Planner} from '../Planner';
const root=createRoot(document.getElementById('root'));
const call=async(op,args)=>{
  window.calls.push({op,args});
  if(op===window.holdOp) await new Promise(resolve=>{window.release=resolve;});
  const fixture=window.replies[op];
  const value=fixture?.byDate ? fixture.byDate[args.date] : fixture;
  if(value && value.failure) throw Error(value.failure);
  return value;
};
function Host({props}) {
  const [accounts,setAccounts]=useState({});
  return <Planner {...props} call={call} localEvents={accounts[props.account] || []} onEvents={events=>setAccounts(a=>({...a,[props.account]:events}))}/>;
}
window.calls=[];window.replies={};window.mount=(props)=>root.render(<Host props={props}/>);

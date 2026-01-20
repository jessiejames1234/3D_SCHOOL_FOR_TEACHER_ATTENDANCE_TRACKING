import Table from "../../components/Table.jsx";
import Modal from "../../components/Modal.jsx";

function DashboardPage(){
  const [summary,setSummary]=React.useState(null);
  React.useEffect(()=>{ (async ()=>{ try{ const data = await apiGet('dashboard/summary'); setSummary(data); }catch(e){ console.error(e); } })(); },[]);
  return (
    <div style={{padding:20}}>
      <h3>Dashboard</h3>
      {summary ? <pre style={{whiteSpace:'pre-wrap'}}>{JSON.stringify(summary,null,2)}</pre> : <div>Loading...</div>}
    </div>
  );
}

export default DashboardPage;

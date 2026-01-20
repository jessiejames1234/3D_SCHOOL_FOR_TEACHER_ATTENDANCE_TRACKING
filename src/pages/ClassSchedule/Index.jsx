import Table from "../../components/Table.jsx";
import Modal from "../../components/Modal.jsx";

function ClassScheduleIndex(){
  const DAY_OPTIONS = ['monday','tuesday','wednesday','thursday','friday','saturday','sunday'];
  const [schedules,setSchedules]=React.useState([]);
  const [rooms,setRooms]=React.useState([]);
  const [offerings,setOfferings]=React.useState([]);
  const [showModal,setShowModal]=React.useState(false);
  const [form,setForm]=React.useState({ room_id:'', offering_id:'', day_of_week:'monday', start_time:'', end_time:'' });
  const [loading,setLoading]=React.useState(false);
  const [error,setError]=React.useState('');

  React.useEffect(()=>{ (async ()=>{ try{ const [s,r,o]=await Promise.all([apiGet('class-schedules'), apiGet('rooms'), apiGet('offerings')]); setSchedules(Array.isArray(s)?s:[]); setRooms(Array.isArray(r)?r:[]); setOfferings(Array.isArray(o)?o:[]); }catch(e){ console.error(e); setError('Failed to load schedules'); } })(); }, []);

  const openModal=()=>{ setForm({ room_id: rooms[0]?.room_id || '', offering_id: offerings[0]?.offering_id || '', day_of_week:'monday', start_time:'', end_time:'' }); setShowModal(true); };
  const closeModal=()=> setShowModal(false);
  const handleChange=(e)=> setForm(p=>({...p, [e.target.name]: e.target.value}));
  const handleSubmit=async(e)=>{ e.preventDefault(); setLoading(true); try{ await apiPost('class-schedules', form); const s = await apiGet('class-schedules'); setSchedules(Array.isArray(s)?s:[]); closeModal(); }catch(err){ console.error(err); setError(err.body?.error || err.message || 'Network error'); } finally{ setLoading(false); } };

  const columns=[ { key:'schedule_id', label:'ID' }, { key:'day_of_week', label:'Day' }, { key:'time', label:'Time', render:(s)=>`${s.start_time?.slice(0,5)||''} - ${s.end_time?.slice(0,5)||''}` }, { key:'room_name', label:'Room' }, { key:'subject', label:'Subject / Section', render:(s)=> `${s.subject_code} - ${s.section_name}` } ];

  return (
    <div style={{padding:20}}>
      <div style={{display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:12}}><h2 style={{margin:0}}>Class Schedule Management</h2><button onClick={openModal}>Add New Schedule</button></div>
      {error && <div style={{color:'red'}}>{error}</div>}
      <Table columns={columns} data={schedules} />
      <Modal show={showModal} title="Add New Class Schedule" onClose={closeModal}>
        <form onSubmit={handleSubmit}>
          <div style={{marginBottom:8}}>
            <label>Room</label>
            <select name="room_id" value={form.room_id} onChange={handleChange} required>
              <option value="">Select room</option>
              {rooms.map(r=> <option key={r.room_id} value={r.room_id}>{r.room_name}</option>)}
            </select>
          </div>
          <div style={{marginBottom:8}}>
            <label>Subject Offering</label>
            <select name="offering_id" value={form.offering_id} onChange={handleChange} required>
              <option value="">Select offering</option>
              {offerings.map(o=> <option key={o.offering_id} value={o.offering_id}>{o.subject_code} - {o.section_name}</option>)}
            </select>
          </div>
          <div style={{marginBottom:8}}>
            <label>Day of Week</label>
            <select name="day_of_week" value={form.day_of_week} onChange={handleChange}>
              {DAY_OPTIONS.map(d=> <option key={d} value={d}>{d}</option>)}
            </select>
          </div>
          <div style={{marginBottom:8}}><label>Start Time</label><input type="time" name="start_time" value={form.start_time} onChange={handleChange} required/></div>
          <div style={{marginBottom:8}}><label>End Time</label><input type="time" name="end_time" value={form.end_time} onChange={handleChange} required/></div>
          <div style={{display:'flex', justifyContent:'flex-end', gap:8}}><button type="button" onClick={closeModal}>Cancel</button><button type="submit">Save Schedule</button></div>
        </form>
      </Modal>
    </div>
  );
}

export default ClassScheduleIndex;

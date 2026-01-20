import { AuthContext } from "../context/AuthContext.jsx";

// Full header + sidebar navbar adapted from RoleCheck layout
export default function Navbar(){
  const { user, logout } = React.useContext(AuthContext);
  const [sidebarOpen, setSidebarOpen] = React.useState(false);
  const [currentHash, setCurrentHash] = React.useState(window.location.hash.slice(1) || '/dashboard');

  React.useEffect(()=>{
    const onHash = ()=> setCurrentHash(window.location.hash.slice(1) || '/dashboard');
    window.addEventListener('hashchange', onHash);
    return ()=> window.removeEventListener('hashchange', onHash);
  }, []);

  const navItems = [
    { label: "Dashboard", path: "/dashboard" },
    { label: "Users", path: "/users" },
    { label: "Attendance", path: "/attendance" },
    { label: "Attendance Management", path: "/attendancemgmt" },
    { label: "Class Schedules", path: "/class-schedules" },
    { label: "Departments", path: "/departments" },
    { label: "Programs", path: "/programs" },
    { label: "Sections", path: "/sections" },
    { label: "Semesters", path: "/semesters" },
    { label: "Subjects", path: "/subjects" },
    { label: "Subject Offerings", path: "/subject-offerings" },
    { label: "Buildings", path: "/building" },
    { label: "Floors", path: "/floors" },
    { label: "Rooms", path: "/rooms" },
  ];

  const toggleSidebar = ()=> setSidebarOpen(s=>!s);
  const closeSidebar = ()=> setSidebarOpen(false);

  const navTo = (path)=>{ window.location.hash = '#'+path; setSidebarOpen(false); };

  const handleLogout = ()=>{
    try{ if (logout) logout(); else { localStorage.removeItem('token'); localStorage.removeItem('user'); window.location.hash='#/login'; } }catch(e){ try{ localStorage.removeItem('token'); localStorage.removeItem('user'); window.location.hash='#/login'; }catch(e){} }
  };

  const headerStyle = {
    height: '56px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 1rem', backgroundColor: '#2ead00', color: '#fff', position: 'sticky', top:0, zIndex:20
  };
  const burgerButtonStyle = { border:'none', background:'transparent', padding:0, display:'flex', flexDirection:'column', gap:'4px', cursor:'pointer' };
  const burgerLineStyle = { width:'20px', height:'2px', backgroundColor:'#fff', borderRadius:'2px' };
  const logoutButtonStyle = { border:'1px solid rgba(255,255,255,0.8)', background:'transparent', color:'#fff', padding:'4px 10px', borderRadius:4, fontSize:'0.85rem', cursor:'pointer' };

  const sidebarStyle = {
    position: 'fixed', top: '56px', left: 0, bottom:0, width: '220px', backgroundColor: '#ffffff', borderRight: '1px solid #ddd', paddingTop: '0.5rem', transition: 'transform 0.2s ease-out', zIndex:25, transform: sidebarOpen? 'translateX(0)' : 'translateX(-100%)'
  };
  const navLinkStyle = { display:'block', padding: '0.5rem 1.25rem', color:'#333', textDecoration:'none', fontSize:'0.95rem', cursor:'pointer' };
  const navLinkActiveStyle = { backgroundColor:'#e9f2ff', fontWeight:600 };
  const overlayStyle = { position:'fixed', inset:0, background:'rgba(0,0,0,0.25)', zIndex:24 };

  return (
    React.createElement(React.Fragment, null,
      React.createElement('header', { style: headerStyle },
        React.createElement('button', { type:'button', onClick: toggleSidebar, style: burgerButtonStyle, 'aria-label':'Toggle navigation' },
          React.createElement('span', { style: burgerLineStyle }),
          React.createElement('span', { style: burgerLineStyle }),
          React.createElement('span', { style: burgerLineStyle })
        ),
        React.createElement('div', { style: { display:'flex', alignItems:'center', gap:'0.5rem' } }, React.createElement('span', { style: { fontWeight:700 } }, '3D School — Teacher Attendance')),
        React.createElement('div', { style: { display:'flex', gap:12, alignItems:'center' } },
          user ? React.createElement(React.Fragment, null,
            React.createElement('span', null, user.first_name || ''),
            React.createElement('button', { onClick: handleLogout, style: logoutButtonStyle }, 'Logout')
          ) : React.createElement('a', { href:'#/login', style: { color:'#fff', textDecoration:'none' } }, 'Login')
        )
      ),

      // Sidebar
      React.createElement('aside', { style: sidebarStyle },
        React.createElement('div', { style: { padding: '1rem 1.25rem', fontWeight:600 } }, 'Navigation'),
        React.createElement('nav', null,
          navItems.map(item => {
            // active when exactly the same path or when currentHash starts with item.path + '/' (subroutes)
            const active = currentHash === item.path || (item.path !== '/' && currentHash.startsWith(item.path + '/'));
            return React.createElement('div', { key: item.path, onClick: ()=> navTo(item.path), style: { ...navLinkStyle, ...(active ? navLinkActiveStyle : {}) } }, item.label);
          })
        )
      ),

      // Overlay for small screens
      sidebarOpen && React.createElement('div', { style: overlayStyle, onClick: closeSidebar })
    )
  );
}

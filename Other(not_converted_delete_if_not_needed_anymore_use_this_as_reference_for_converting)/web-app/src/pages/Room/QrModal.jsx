import { useEffect, useRef } from "react";
import Modal from "../../components/Modal.jsx";
import QRCode from "qrcode";


export default function QrModal({ show, onClose, token, active }) {
  const canvasRef = useRef(null);


  useEffect(() => {
    if (!show || !token) return;
    const canvas = canvasRef.current;
    const data = token; // token only as requested
    QRCode.toCanvas(canvas, data, { width: 240 }, function (error) {
      if (error) console.error(error);
    });
  }, [show, token]);


  const download = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const url = canvas.toDataURL("image/png");
    const a = document.createElement("a");
    a.href = url;
    a.download = `qr_${token}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };


  return (
    <Modal show={show} title={`QR Code ${active ? '(Active)' : '(Inactive)'}`} onClose={onClose} size="sm">
      <div className="text-center">
        <canvas ref={canvasRef} />
        <div className="mt-3 d-flex justify-content-center gap-2">
          <button className="btn btn-primary" onClick={download} disabled={!token}>Download</button>
        </div>
      </div>
    </Modal>
  );
}

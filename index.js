const { 
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason
} = require('@whiskeysockets/baileys');
const { Boom } = require('@hapi/boom');
const pino = require('pino');
const express = require('express');
const qrcode = require('qrcode');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const Papa = require('papaparse');
require('dotenv').config();

// --- Delay Configuration (in milliseconds) ---
const MIN_DELAY_MS = 3000;
const MAX_DELAY_MS = 8000;

const app = express();
app.use(express.json());
const port = process.env.PORT || 3000;
app.use(express.static(path.join(__dirname, 'frontend')));

let sessions = {};
const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function getSessionFolder(id) {
    return path.join(__dirname, "sessions", id);
}

async function connectToWhatsApp(sessionId) {
    const sessionPath = getSessionFolder(sessionId);
    if (!fs.existsSync(sessionPath)) { fs.mkdirSync(sessionPath, { recursive: true }); }
    
    const { state, saveCreds } = await useMultiFileAuthState(sessionPath);
    const sock = makeWASocket({ logger: pino({ level: 'silent' }), auth: state });
    
    sessions[sessionId] = { sock, qrCodeData: null, connectionStatus: 'disconnected' };

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
            sessions[sessionId].connectionStatus = 'waiting_for_qr';
            qrcode.toDataURL(qr, (err, url) => {
                if (!err) sessions[sessionId].qrCodeData = url;
            });
        }

        if (connection === 'close') {
            const reason = new Boom(lastDisconnect?.error)?.output?.statusCode;
            sessions[sessionId].connectionStatus = 'disconnected';
            sessions[sessionId].qrCodeData = null;
            if (reason === DisconnectReason.loggedOut) {
                fs.rmSync(sessionPath, { recursive: true, force: true });
                delete sessions[sessionId];
            } else {
                connectToWhatsApp(sessionId);
            }
        } else if (connection === 'open') {
            sessions[sessionId].connectionStatus = 'connected';
            sessions[sessionId].qrCodeData = null;
        }
    });
}

const upload = multer({ dest: 'uploads/' });
const uploadFields = upload.fields([
    { name: 'files', maxCount: 10 },
    { name: 'contactsFile', maxCount: 1 }
]);

app.get('/qr/:sessionId', (req, res) => {
    const { sessionId } = req.params;
    if (!sessions[sessionId]) {
        connectToWhatsApp(sessionId);
        return res.json({ status: false, message: "Session starting, QR not yet generated" });
    }
    if (sessions[sessionId].connectionStatus === 'connected') {
        return res.json({ status: false, message: "Already Connected" });
    }
    if (sessions[sessionId].qrCodeData) {
        return res.json({ status: true, qr: sessions[sessionId].qrCodeData });
    }
    res.json({ status: false, message: "QR not available" });
});

app.get('/status/:sessionId', (req, res) => {
    const { sessionId } = req.params;
    if (!sessions[sessionId]) {
        return res.json({ status: false, message: "Session not initialized" });
    }
    const status = sessions[sessionId].connectionStatus;
    if (status === 'connected') {
        return res.json({ status: true, result: "Session connected" });
    }
    res.json({ status: false, message: "Session not connected" });
});

// MODIFIED TO STREAM RESULTS
app.post('/send-message/:sessionId', uploadFields, async (req, res) => {
    // Set headers for streaming
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const { sessionId } = req.params;
    const { message, contactsManual } = req.body;
    const messageFiles = req.files?.files || [];
    const contactsFile = req.files?.contactsFile ? req.files.contactsFile[0] : null;

    if (!sessions[sessionId] || sessions[sessionId].connectionStatus !== 'connected') {
        res.write(`data: ${JSON.stringify({error: 'WhatsApp is not connected.'})}\n\n`);
        return res.end();
    }

    let parsedContacts = [];
    try {
        if (contactsFile) {
            const fileContent = fs.readFileSync(contactsFile.path, 'utf8');
            const parsed = Papa.parse(fileContent, { skipEmptyLines: true });
            parsedContacts = parsed.data.map(row => ({ phoneNo: row[0] }));
            fs.unlinkSync(contactsFile.path);
        } else if (contactsManual) {
            const numbers = contactsManual.split(',');
            parsedContacts = numbers.map(num => num.trim()).filter(num => num).map(num => ({ phoneNo: num }));
        } else {
            res.write(`data: ${JSON.stringify({error: 'No contacts provided.'})}\n\n`);
            return res.end();
        }
    } catch (e) {
        res.write(`data: ${JSON.stringify({error: 'Invalid contacts format.'})}\n\n`);
        return res.end();
    }

    const sock = sessions[sessionId].sock;
    const messageText = message || "";
    
    for (let i = 0; i < parsedContacts.length; i++) {
        const contact = parsedContacts[i];
        let result = {};

        if (!contact.phoneNo) continue;

        const formattedNumber = `${String(contact.phoneNo).replace(/\D/g, '')}@s.whatsapp.net`;

        try {
            const [exists] = await sock.onWhatsApp(formattedNumber);
            if (!exists || !exists.exists) {
                result = { number: contact.phoneNo, status: false, message: 'Number does not have WhatsApp' };
            } else {
                if (messageFiles.length > 0) {
                    for (let file of messageFiles) {
                        let mediaType;
                        if (file.mimetype.startsWith('image/')) mediaType = 'image';
                        else if (file.mimetype.startsWith('video/')) mediaType = 'video';
                        else mediaType = 'document';
                        const media = { [mediaType]: fs.readFileSync(file.path), caption: messageText };
                        if (mediaType === 'document') media.fileName = file.originalname;
                        await sock.sendMessage(formattedNumber, media);
                    }
                } else if (messageText) {
                    await sock.sendMessage(formattedNumber, { text: messageText });
                } else {
                    result = { number: contact.phoneNo, status: false, message: 'No file or message to send.' };
                }

                if (!result.message) {
                    result = { number: contact.phoneNo, status: true, message: 'Message sent successfully' };
                }
            }
        } catch (error) {
            result = { number: contact.phoneNo, status: false, message: 'Failed to send message' };
        }

        // Stream the result for this contact
        res.write(`data: ${JSON.stringify(result)}\n\n`);

        if (i < parsedContacts.length - 1) {
            const randomDelay = Math.floor(Math.random() * (MAX_DELAY_MS - MIN_DELAY_MS + 1)) + MIN_DELAY_MS;
            await delay(randomDelay);
        }
    }

    // After loop, clean up files and end the stream
    for (let file of messageFiles) {
        fs.unlinkSync(file.path);
    }
    
    // Signal that the process is done
    res.write(`event: done\ndata: All messages processed.\n\n`);
    res.end();
});

app.listen(port, () => {
    console.log(`Server running on http://localhost:${port}`);
});
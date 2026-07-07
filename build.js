const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const manifestPath = path.join(__dirname, 'manifest.json');
const indexPath = path.join(__dirname, 'index.js');

// 1. SHA256 hash of index.js (LF-normalized)
const fileContent = fs.readFileSync(indexPath, 'utf8');
const normalizedContent = fileContent.replace(/\r\n/g, '\n');
const hashSum = crypto.createHash('sha256');
hashSum.update(normalizedContent, 'utf8');
const hexHash = hashSum.digest('hex');

// 2. Read manifest
let manifest = {};
try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
} catch (e) {
    console.error("Error reading manifest.json:", e);
    process.exit(1);
}

// 3. Update hash
manifest.hash = hexHash;

// 4. Auto-increment patch version
if (manifest.version) {
    const parts = manifest.version.split('.');
    if (parts.length === 3) {
        const patch = parseInt(parts[2], 10);
        if (!isNaN(patch)) {
            parts[2] = (patch + 1).toString();
            manifest.version = parts.join('.');
            console.log(`Auto-incremented version to ${manifest.version}`);
        }
    }
}

// 5. Write manifest back
try {
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    console.log(`Successfully updated manifest.json!`);
    console.log(`New Hash: ${hexHash}`);
} catch (e) {
    console.error("Error writing manifest.json:", e);
    process.exit(1);
}

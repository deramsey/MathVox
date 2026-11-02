// Runtime branding: lets one deployment serve both the public MathVox site
// and the custom-branded NCCCS/VLC instance (per the Wake Tech VLC Scope of
// Work), picked by hostname so no build step or separate codebase is needed.
// Classic (non-module) script, loaded in <head> before the page body, so
// document.title and the data-brand attribute are set before first paint.
//
// Until the real NCCCS/VLC domain is assigned, test with ?brand=vlc.
(function () {
    var BRANDS = {
        vlc: {
            hosts: ['mathvox-vlc.vercel.app'], // TODO: add the real NCCCS/VLC domain once assigned
            titleBrand: 'MathVox for the VLC',
            logoSrc: './resources/brand/vlc-logo.png',
            logoAlt: 'NC Community College System Virtual Learning Community home',
            footerNote: 'Licensed to the NC Community College System Virtual Learning Community. Everything runs in your browser. Nothing is uploaded.'
        }
    };

    function pickBrand() {
        var param = new URLSearchParams(location.search).get('brand');
        if (param && BRANDS[param]) return param;
        var host = location.hostname;
        for (var key in BRANDS) {
            if (BRANDS[key].hosts.indexOf(host) !== -1) return key;
        }
        return null;
    }

    var brandKey = pickBrand();
    if (!brandKey) return;

    var brand = BRANDS[brandKey];
    window.__mathVoxBrand = brand;
    document.documentElement.dataset.brand = brandKey;
    document.title = document.title.replace('MathVox', brand.titleBrand);
})();

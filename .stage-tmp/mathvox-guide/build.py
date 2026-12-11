
from pathlib import Path
from PIL import Image
from docx import Document
from docx.shared import Inches, Pt, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.opc.constants import RELATIONSHIP_TYPE as RT

root = Path('.stage-tmp/mathvox-guide')
doc = Document()
doc.core_properties.title = 'MathVox User Guide'
doc.core_properties.subject = 'Accessible equation conversion and whole-page review'
doc.core_properties.author = 'MathVox Guide'
section = doc.sections[0]
section.page_width, section.page_height = Inches(8.5), Inches(11)
section.top_margin = section.bottom_margin = section.left_margin = section.right_margin = Inches(1)
section.header_distance = section.footer_distance = Inches(.48)

for name in ['Normal','Title','Heading 1','Heading 2','Caption','Header','Footer','List Bullet']:
    s = doc.styles[name]
    s.font.name = 'Times New Roman'
    s.font.size = Pt(12)
    s.font.color.rgb = RGBColor(0,0,0)
    s.font.italic = False
    font = s.element.get_or_add_rPr().rFonts
    for k in ('asciiTheme','hAnsiTheme','eastAsiaTheme','cstheme'):
        font.attrib.pop(qn('w:'+k), None)
    s.paragraph_format.line_spacing = 1.1
    s.paragraph_format.space_after = Pt(6)
    s.paragraph_format.space_before = Pt(0)
    for border in s.element.xpath('./w:pPr/w:pBdr/w:bottom'):
        border.set(qn('w:val'),'nil')
for name,size in [('Title',19),('Heading 1',15),('Heading 2',12),('Caption',10),('Header',10),('Footer',10)]:
    doc.styles[name].font.size = Pt(size)
doc.styles['Heading 2'].paragraph_format.space_before = Pt(7)
doc.styles['Caption'].paragraph_format.keep_with_next = False

header = section.header.paragraphs[0]
header.add_run('MathVox User Guide')
footer = section.footer.paragraphs[0]
footer.alignment = WD_ALIGN_PARAGRAPH.CENTER
field = OxmlElement('w:fldSimple')
field.set(qn('w:instr'),'PAGE')
footer._p.append(field)

def link(p, label, target, internal=False):
    h = OxmlElement('w:hyperlink')
    if internal:
        h.set(qn('w:anchor'),target)
    else:
        h.set(qn('r:id'),p.part.relate_to(target,RT.HYPERLINK,is_external=True))
    r = OxmlElement('w:r')
    pr = OxmlElement('w:rPr')
    color = OxmlElement('w:color'); color.set(qn('w:val'),'164D74'); pr.append(color)
    u = OxmlElement('w:u'); u.set(qn('w:val'),'single'); pr.append(u)
    t = OxmlElement('w:t'); t.text = label
    r.extend([pr,t]); h.append(r); p._p.append(h)

def p(text='', style=None):
    par = doc.add_paragraph(style=style)
    for i, part in enumerate(text.split('**')):
        if part:
            par.add_run(part).bold = i % 2 == 1
    return par

def h(text):
    doc.add_heading(text,2)

def steps(*items):
    numbering = doc.part.numbering_part.element
    first = numbering.xpath('./w:num')[0]
    abstract_id = first.xpath('./w:abstractNumId')[0].get(qn('w:val'))
    decimal = [a for a in numbering.xpath('./w:abstractNum') if a.xpath('./w:lvl/w:numFmt[@w:val="decimal"]',namespaces={'w':'http://schemas.openxmlformats.org/wordprocessingml/2006/main'})]
    for a in decimal:
        lv = a.xpath('./w:lvl[@w:ilvl="0"]/w:pStyle[@w:val="ListNumber"]',namespaces={'w':'http://schemas.openxmlformats.org/wordprocessingml/2006/main'})
        if lv:
            abstract_id=a.get(qn('w:abstractNumId')); break
    num_id = max(int(n.get(qn('w:numId'))) for n in numbering.xpath('./w:num'))+1
    num = OxmlElement('w:num'); num.set(qn('w:numId'),str(num_id))
    ref = OxmlElement('w:abstractNumId'); ref.set(qn('w:val'),abstract_id); num.append(ref)
    override = OxmlElement('w:lvlOverride'); override.set(qn('w:ilvl'),'0')
    start = OxmlElement('w:startOverride'); start.set(qn('w:val'),'1'); override.append(start); num.append(override)
    numbering.append(num)
    for item in items:
        par = p(item)
        np = par._p.get_or_add_pPr().get_or_add_numPr()
        np.get_or_add_ilvl().val = 0
        np.get_or_add_numId().val = num_id

def bullets(*items):
    for item in items:
        p(item,'List Bullet')

def code(lines):
    par = p()
    par.paragraph_format.left_indent = Inches(.23)
    par.paragraph_format.keep_together = True
    r = par.add_run(lines)
    r.font.size = Pt(11)

def chapter(page,title):
    doc.add_page_break()
    par = doc.add_heading(title,1)
    start = OxmlElement('w:bookmarkStart')
    end = OxmlElement('w:bookmarkEnd')
    for obj in (start,end): obj.set(qn('w:id'),str(page))
    start.set(qn('w:name'),f'page{page}')
    par._p.insert(1,start); par._p.append(end)

figure_number = 0
def fig(name, caption, alt, width=6.5, height=4.6, crop=None):
    global figure_number
    source = root / (name+'.png')
    if crop:
        with Image.open(source) as im:
            box = tuple(round(v*(im.width if i%2==0 else im.height)) for i,v in enumerate(crop))
            dest = root / (name+'-crop.png')
            im.crop(box).save(dest)
            source = dest
    with Image.open(source) as im:
        width = min(width,height*im.width/im.height)
    par = p()
    par.alignment = WD_ALIGN_PARAGRAPH.CENTER
    par.paragraph_format.space_before = Pt(4)
    par.paragraph_format.space_after = Pt(3)
    par.paragraph_format.keep_with_next = True
    shape = par.add_run().add_picture(str(source),width=Inches(width))
    shape._inline.docPr.set('descr',alt)
    figure_number += 1
    par = p(f'Figure {figure_number}. {caption}','Caption')
    par.alignment = WD_ALIGN_PARAGRAPH.CENTER

base = 'https://math-vox.vercel.app/'
doc.add_paragraph('MathVox User Guide','Title')
p('Convert a single equation into accessible math for a course or document, or review all the equations in existing page HTML. The examples use the live MathVox site.')
pars = p()
link(pars,'Open MathVox',base)
steps('Enter an equation in **Your equation** using the editor, the **LaTeX** tab, or the **Draw** tab.',
      'Choose the destination under **Where is it going?**.',
      'Copy the result or download the SVG. Follow the instructions shown under the output button.')
fig('01-home','The Convert page on desktop. The equation editor is on the left and the destination and output are on the right.',
    'MathVox navigation shows Convert, Whole page, Quick-start guide and Privacy. The three numbered panels guide input, destination and copying.',height=3.35,crop=(.05,0,.95,.87))
h('Find a walkthrough')
for label,page in [('Type, paste LaTeX, draw, and listen',2),('Choose an output and resolve ambiguous notation',6),
                   ('Export to Canvas, Word, web, slides, Braille or another math tool',7),
                   ('Review and convert a whole page',11),('Share, change display settings, or troubleshoot',14),('See Braille, interchange formats, and whole-page meaning controls',16)]:
    par=p()
    par.paragraph_format.space_after=Pt(3)
    link(par,label,f'page{page}',True)
    par.add_run(f'  (page {page})')

chapter(2,'Type and edit an equation')
steps('Select **Your equation**. For a first example, type **x^2**, press **Space** to leave the exponent, then type **+4**. Check that only the 2 is raised.',
      'To insert a symbol or template, select the keyboard icon inside the field. Use the on-screen keys to enter fractions, roots, operators or other notation. The field also has an options menu.',
      'To start over, select **Clear** beside the field. Select **Undo Clear** before entering anything new if you cleared the equation by mistake.')
fig('04-keyboard','The on-screen keyboard below the typed expression x² + 4.',
    'The main equation field contains x squared plus four. A math keyboard with symbol, number and template keys is open along the bottom.',height=4.15,crop=(.05,.135,.95,1))
h('Keyboard reference')
bullets('Use **/** for a fraction, **^** for an exponent, **_** for a subscript, or **\\** for raw LaTeX at the cursor.',
        'Use **Tab** and **Shift+Tab** for placeholders, the arrow keys to move through an expression, and **Space** to leave a group.',
        'While in the editor, press **Shift+Alt+Space** to toggle the math keyboard, **Alt+Space** for the options menu, or **Ctrl+Alt+Down Arrow** to listen. On Mac use **Option** for **Alt**. See **Type → All keyboard shortcuts**.')

chapter(3,'Paste or edit LaTeX')
steps('Select **LaTeX** below **Your equation**. The text box also lets you inspect the LaTeX for math you entered in the editor.',
      'Paste **\\frac{x+1}{2}** to try a fraction. Use the expression by itself in this tab. Whole-page input uses delimiters to identify where each LaTeX expression begins and ends.',
      'Select **Convert** or press **Ctrl+Enter**. Check the fraction in **Your equation** and confirm that x + 1 is the full numerator and 2 is the denominator.')
fig('05-latex','The LaTeX tab, with a fraction ready to convert.',
    'The source box contains backslash frac, then x plus 1 and 2 in separate brace groups. Convert appears directly below.',width=5.75,height=2.7)
h('Practice expressions')
bullets('**x_{1}^{2}+4** combines a subscript and a superscript. Check which characters attach to x.',
        '**\\sqrt{x+1}** keeps x + 1 under the radical.',
        '**\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}** combines a fraction, plus-or-minus sign, exponent and square root.')
p('If the preview looks incomplete, check paired braces and required arguments, convert again, then compare the rendered equation to the original.')

chapter(4,'Draw an equation')
steps('Select **Draw**. On first use, allow time for MathVox to download the handwriting model, about 17 MB. The browser can reuse the cached model.',
      'Draw with a mouse, pen or finger. Pause between the completed drawing and the review so MathVox can show what it recognized.',
      'Check **Recognized** and the **LaTeX** underneath. Use **Undo Stroke** to remove the last stroke or **Clear Drawing** to restart.',
      'Select **Insert into Equation**. The recognized content is inserted at the cursor in **Your equation**. Check the combined result, especially if the field already contained math.')
fig('16-draw','A handwritten 2 that the recognizer interpreted as a superscript. Check the LaTeX before inserting.',
    'A handwritten 2 appears in the drawing pad above Undo Stroke, Clear Drawing and Insert into Equation. The recognized LaTeX is caret 2.',width=5.65,height=4.45)
p('For a standalone 2, use **Type** or enter **2** in **LaTeX** if the recognizer keeps interpreting the stroke as a superscript. Keyboard-only users can use either of those tabs.')

chapter(5,'Listen and compare reading styles')
steps('Enter the sample **\\frac{x+1}{2}**. In **Screen readers will hear**, select **MathSpeak** for explicit structural cues or **ClearSpeak** for a more conversational reading.',
      'Select **Listen** to hear the current preview through your browser’s speech voice.',
      'Select **Read or listen** under the destination options to open **Compare reading styles**. Listen to each version, use the preferred style, and select **Copy description** to use its wording in a caption, script or alt text.')
fig('13-read-preview','The speech preview beside the equation editor.', 'The MathSpeak preview shows separate fraction boundary cues and a Listen button.',width=5.9,height=2.05)
fig('12-readings','The same fraction in MathSpeak and ClearSpeak.',
    'Side-by-side cards show the MathSpeak and ClearSpeak text, each with a Listen button. The ClearSpeak card offers Use ClearSpeak.',width=6.35,height=3.13)
p('The preview is MathVox’s rendering. Actual wording can vary with the screen reader, math engine and user settings. Check the final material in the environment where it will be used.')

chapter(6,'Choose the destination and check meaning')
fig('06-destinations','Choose the destination before copying the output.',
    'Six choices are Canvas page, Word document, Web page, Slides or image, Braille, and Read or listen. Other math tools expands below.',width=5.65,height=2.95)
p('Use **Canvas page** for MathML, the markup screen readers can navigate as math. **Word document** gives an editable equation. **Web page** pairs a visual with MathML. Choose **Slides or image** for an SVG with suggested alt text, **Braille** for Nemeth, or **Read or listen** for a text description.')
h('Resolve ambiguous notation when prompted')
p('For example, enter **(1,3)** and select **Canvas page**. In **Say what it means**, select **Point (coordinates)** or **Open interval** according to the lesson. Leave the meaning unspecified if the choice is undecided. Some bracketed intervals receive an automatic meaning that you can review.')
fig('15-meaning','The author has identified (1,3) as coordinates.',
    'The meaning picker displays Point (coordinates) for (1,3) and confirms the coordinate intent was added to MathML.',width=5.55,height=2.0)
p('Meaning choices guide compatible MathML readers such as MathCAT. The description, Braille and Listen preview use their own reading rules.')

chapter(7,'Paste one equation into Canvas')
steps('Choose **Canvas page** and review the checks below **Copy for Canvas**. If **Say what it means** appears, make the choice that matches the lesson.',
      'Select **Copy for Canvas**. To inspect the markup, expand **Show MathML code**.',
      'In Canvas, edit the destination page and open its **</>** HTML editor. Paste the MathML at the intended position in the HTML.',
      'Switch back to the visual editor. Confirm the equation and surrounding text, save, then reopen the page and check how the equation renders and reads.')
fig('07-canvas','Canvas output, MathML checks, and the HTML editor instructions.',
    'The Copy for Canvas and Copy share link buttons appear above checks and a Pasting into Canvas instruction box.',width=5.45,height=4.65)
p('If raw tags appear as text, undo the paste and check that you were in the HTML source editor. For multiple equations already on the page, see **Review a whole page** on page 11.')

chapter(8,'Paste an editable equation into Word')
steps('Choose **Word document**. Select **Copy for Word**.',
      'In Microsoft Word, place the cursor where the equation belongs and paste with **Ctrl+V**, or **Command+V** on Mac.',
      'Select the pasted result to verify that Word recognizes it as an editable equation. For an equation within a sentence, choose **Inline** from the equation menu if needed.')
fig('08-word','Word output and its paste instructions.',
    'Copy for Word is available. The check says the output pastes as an editable Word equation that screen readers can explore.',width=5.45,height=4.7)
p('If Word displays the markup as text, undo and try **Paste Special → Unformatted Text**, as MathVox suggests. If the destination requires a picture, use **Slides or image** and add the suggested alt text to the inserted image.')

chapter(9,'Publish math on a web page')
steps('Choose **Web page** and review the preview and checks. Select **Copy HTML for your page**.',
      'Open the destination’s HTML source editor and paste the snippet at the intended location. **Show HTML code** previews the snippet in MathVox.',
      'Check the published page or preview. The visible SVG carries the visual equation and hidden MathML provides navigable math to compatible screen readers.',
      'If the destination strips MathML or inline styles, try **Slides or image** and add the equation description to the image’s alt-text field.')
fig('09-web','Web page output provides an SVG and hidden MathML in an HTML snippet.',
    'The main button reads Copy HTML for your page. An equation preview appears above the check and the web paste instructions.',width=5.5,height=4.65)

chapter(10,'Export an image, Braille, or another math format')
h('Slides or image')
steps('Select **Slides or image**. Set **Image size** and **Colors**, then check the preview. Sizes run from 100% (like 12 pt text) to 400% (like 48 pt text). Color choices include transparent, white, black, yellow and cream backgrounds.',
      'Select **Download .svg image** to save the file, or **Copy SVG code** for a tool that accepts SVG source. Insert the saved SVG as a picture in your destination.',
      'Use **Copy** by the suggested alt text. Paste it into the inserted image’s alt-text field and verify it there. In Word, open **View Alt Text** from the picture’s context menu.')
fig('24-image-config','SVG download, image settings, and suggested alt text.',
    'Image controls show 150 percent large print and Black on cream, with the download and copy actions above and suggested alt text below.',width=6.25,height=3.08,crop=(0,0,1,.59))
h('Braille and other math tools')
p('Choose **Braille → Copy braille** for Unicode Nemeth cells. Use the result in a compatible document, display or embossing workflow. Ask a Braille transcriber to check it before student use. UEB is unavailable in this tool.')
bullets('**LaTeX** copies source for LaTeX-aware editors. **ASCII Math** copies linear math notation for compatible tools.',
        '**MathJSON** copies structured mathematical data. Confirm that the receiving tool accepts MathJSON.')
p('Find these three formats under **Other math tools**. Use the format-specific **Copy** button, then confirm that the destination interpreted the expression correctly.')

chapter(11,'Review a whole page')
p('Use **Whole page** in the navigation when you have several equations in one Canvas page, HTML document or plain-text draft.')
steps('In Canvas, edit your page and open **</>** to view its HTML. Select all the source and copy it. For a practice run, use the sample below.',
      'Paste into **Page HTML or text**, then select **Find equations**. MathVox displays a count and one review card for each detected equation.')
code('<h2>Practice with functions</h2>\n<p>Evaluate $f(x)$ at $x=3$.</p>\n<p>Then simplify the fraction:</p>\n$$\\frac{x+1}{2}$$')
fig('17-page-input','The example page in MathVox before Find equations.',
    'Page HTML or text contains a heading, two inline LaTeX expressions and a display fraction. Find equations appears below.',width=6.45,height=3.55)
h('What MathVox looks for')
p('The scanner recognizes Canvas equation images, MathType images with embedded MathML, existing MathML, and delimited LaTeX. For LaTeX, use **$...$** or **\\(...\\)** inline and **$$...$$** or **\\[...\\]** for displayed math. Use supported markup for any equation that currently exists only as a picture.')

chapter(12,'Check and correct individual equations')
steps('Read the summary under **Check the equations**. In each card, check the source label, rendered expression and **Reads as** line if shown.',
      'Review any **Say what it means** choices. Where MathVox knows the LaTeX, expand **Edit the LaTeX for equation [number]**, make the correction, and select **Update equation**. Recheck that card and its meaning choices.',
      'Use **Open equation [number] in the main editor (new tab)** if you need the single-equation editor. To apply a correction to the whole page, enter it in the review card and select **Update equation**.')
fig('18-page-review','A detected inline LaTeX expression with a source label and review actions.',
    'Equation 1 is labeled LaTeX in the text. It shows f(x), a reading preview, a MathML check, an edit control, and a link to the main editor.',width=6.35,height=2.3)
fig('19-page-edit','Editing the source before selecting Update equation.',
    'The edit field for equation 1 contains g(t) with the Update equation button to the right.',width=6.35,height=.75)
h('Interpret the checks')
bullets('**Ready** means MathVox has usable output. Review the rendered math and any unresolved meanings.',
        '**Already accessible** indicates existing MathML that can be retained as supplied. A repair message identifies a change MathVox made.',
        '**Left unchanged** means MathVox kept the original equation. Review or replace it before relying on the page’s math accessibility.')

chapter(13,'Copy the corrected page back to Canvas')
steps('When review is complete, select **Copy fixed page**. Expand **Show the fixed page’s HTML** if you want to inspect the result or select it manually.',
      'In Canvas, return to the same page’s **</>** HTML editor. Select the existing source and paste the corrected page in its place.',
      'Switch back to the visual editor and check the surrounding text and layout as well as the converted equations. Save the page and reopen it to verify the result.')
fig('20-page-copy','The Copy the fixed page panel after copying the corrected HTML.',
    'The button shows Copied. The panel gives Canvas paste-back steps and offers Show the fixed page’s HTML.',width=6.4,height=2.35)
h('Before replacing the original page')
p('MathVox replaces the recognized, usable equation markup and preserves surrounding source. Keep a copy of the original while reviewing. In the sample, expect three detected equations and the display fraction on its own line.')
p('If an equation was left unchanged, identify it from its review card and address it in the page or supply corrected markup. If no equations were found, confirm that Canvas HTML was copied from the source editor or that plain-text LaTeX uses supported delimiters, then run **Find equations** again.')

chapter(14,'Share, adjust the display, and manage privacy')
h('Share your current equation')
p('On **Convert**, select **Copy share link**. Opening that link loads the equation and selected format. Meaning choices are included when applicable. Send a link only to the intended recipients because the equation is encoded in it.')
h('Adjust the interface')
p('Use **Dark mode** and **Dyslexia font** in the header. MathVox remembers display settings in the browser and follows system high-contrast settings. On a narrow screen, scroll from the equation input to the destination and then to the output. For keyboard navigation, use the skip link and use Left or Right Arrow to switch input tabs when a tab has focus.')
fig('22-privacy','The Privacy page with Dark mode and Dyslexia font enabled.',
    'The Privacy page is shown in dark mode. Both display toggles appear in the header above the privacy information.',width=6.25,height=2.72,crop=(.05,0,.95,.62))
h('Understand what the browser keeps')
p('MathVox says it processes conversions locally. The browser can remember the last equation, selected output, reading style, meaning choices and display settings. Whole-page input and drawings are temporary. The browser may keep the handwriting model in its cache.')
p('Copy actions place the result on your device’s clipboard. Speech uses a browser or operating-system voice. An online voice may send the spoken text to its provider. On a shared device, clear the equation and relevant browser site data when needed.')
par=p()
link(par,'MathVox Privacy',base+'privacy.html')

chapter(15,'Troubleshoot and verify the result')
bullets('**Nothing appears below the editor.** Check that the equation field contains math. If you pasted into **LaTeX**, select **Convert**. For asynchronous exports, allow the output to finish generating.',
        '**A group has the wrong scope.** Check braces in LaTeX or move the cursor out of the exponent or fraction before entering surrounding terms.',
        '**The drawing is misread.** Write larger, space symbols clearly and pause. Undo the last stroke or clear and redraw. Switch to the text editor if needed.',
        '**Speech is silent.** Play the preview again and check the tab and device volume, audio output device and available system speech voices.',
        '**A copy failed or pasted the wrong material.** Select the intended destination again and retry. Where available, expand the output’s code section and copy the markup manually.',
        '**An image is hard to read.** Set a larger **Image size** or a contrasting **Colors** preset, download the updated SVG, and verify the inserted image and its alt text.',
        '**A screen reader says something unexpected.** Compare the source and preview, review meaning choices, and test saved MathML in the target screen reader and application.',
        '**Whole page missed an expression.** Check its source type and delimiters. For a plain image or an equation with unusable markup, recreate it with **Convert** and review the replacement.')
h('On-site help')
p('The **Quick-start guide** includes a destination table, reading style guidance and a whole-page overview. The **Privacy** page describes local storage, sharing, voice playback and handwriting.')
par=p()
link(par,'MathVox Quick-start guide',base+'help.html')
fig('21-help','The site’s Quick-start guide.',
    'The Quick-start guide opens with three steps and a table that matches destinations to export formats.',width=6.0,height=2.15,crop=(.205,.12,.795,.58))

chapter(16,'Reference screenshots for advanced options')
fig('11-braille','Nemeth output and its transcription review prompt.',
    'Copy braille appears above the transcriber review prompt and the displayed Braille cells.',width=6.1,height=2.65)
fig('14-other','The interchange formats under Other math tools.',
    'The expanded row shows LaTeX, ASCII Math, and MathJSON, with MathJSON selected.',width=6.2,height=1.1,crop=(0,.86,1,1))
fig('25-page-meaning','A Whole page card can offer a meaning choice after an edit.',
    'The edited LaTeX equation card shows an ambiguous ordered pair and a Say what it means control.',width=6.4,height=3.15)
p('The output buttons follow the selected destination. In Whole page, choose a meaning on the affected card and recheck it before copying the corrected page.')
doc.save('docs/MathVox User Guide.docx')
print(f'Saved {figure_number} embedded screenshots.')


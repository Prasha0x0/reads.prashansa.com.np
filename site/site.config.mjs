import shelf from './src/data/film-shelf.json' with { type: 'json' };
const titles = books => books.map(b => shelf.titles[b.id]).join(' · ');
const first = shelf.output[0];
const reason = first.reasons[0];
const clue = reason.kind === 'cf' ? 'reading patterns' : 'similar book descriptions';
export const routes = ['/', '/paper/', '/about/', '/how/', '/map/', '/shelves/', '/list/', '/book/', '/read/'];
export default {
  name: 'The night library', slug: 'pustak', pages: {story: false},
  film: { duration: 24, chapters: [
    {id:'atlas', start:0, label:'Atlas', title:'A light for every book', detail:'A light wakes in the binding. Across two pages, 100,000 books take their places.', reading:'Books that readers shelve together gather near one another. The large clusters labelled here are '+shelf.labels.map(c=>c.label).join(', ')+'. Each light sits at its measured position on the Goodreads map. Slower devices show a fixed sample of those lights or chapter stills.'},
    {id:'shelf', start:5, label:'Shelf', title:'Five books on one shelf', detail:titles(shelf.input), reading:'I gave each book five stars and asked the browser for four picks.'},
    {id:'neighbours', start:11, label:'Neighbours', title:'What belongs beside them?', detail:titles(shelf.output), reading:'Paper slips travel to each pick. The second shelf holds the final results from the same scorer used on this page.'},
    {id:'reason', start:19, label:'Reason', title:shelf.titles[first.id], detail:'One clue: '+clue+' connect it to '+shelf.titles[reason.book]+'.', reading:'The two shelves settle back into the map. Try a different starting shelf to see what changes.'}
  ], poster:{wide:4.3,tall:3.25,og:4.3,card:4.3},loop:{start:1.25,length:7} }
};
